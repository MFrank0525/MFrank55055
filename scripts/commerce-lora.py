"""Local Qwen adapter: predict seven bounded poster decisions. No text generation or publishing."""
import os
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.umask(0o077)
import hashlib
from importlib.metadata import version
import json
import math
from pathlib import Path
import random
import runpy
import sys
import tempfile
import numpy as np
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
from mlx.utils import tree_flatten
import commerce_readout as readout
from weight_audit import snapshot, fingerprint, measure
from commerce_objective import anchor_loss, prompt_ids, balance, diagnostics, product_pairs, contrast_mask, ranking_loss, panel

core = runpy.run_path(str(Path(__file__).with_name("scene-lora.py")))
ROOT = core["ROOT"] / "commerce"
BASE = core["BASE"]
VERSION = "cover-structure-qwen-v1"
NAMES = ["style", "layout", "cue", "setting", "headline", "subtitle", "points"]
TITLES = ["视觉风格", "图文布局", "需求线索", "场景", "主标题字数", "副标题字数", "卖点平均字数"]
BINDING = dict(base=BASE, schema=VERSION, rank=core["RANK"], scale=core["SCALE"],
               layers=list(core["LAYERS"]), targets=list(core["TARGETS"]))


def sha(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def read(file):
    return json.loads(file.read_text())


def write(file, data):
    with tempfile.NamedTemporaryFile(dir=file.parent, mode="w", delete=False) as f:
        json.dump(data, f, allow_nan=False, ensure_ascii=False, separators=(",", ":"))
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, file)


def verify_snapshot():
    manifest = core["verified_manifest"]()
    entries = [manifest["config"], *manifest["layers"]]
    for item in entries:
        file = core["BASE_DIR"] / "blobs" / item["digest"].replace(":", "-")
        h = hashlib.sha256()
        with file.open("rb") as f:
            for block in iter(lambda: f.read(4194304), b""):
                h.update(block)
        if item["digest"] != "sha256:" + h.hexdigest() or item["size"] != file.stat().st_size:
            raise ValueError("Retained base verification failed")
    print("Verified snapshot", BASE, len(entries), flush=True)


def check_data(data):
    if data["base"] != BASE or data["schema"] != VERSION or list(data["fields"]) != NAMES:
        raise ValueError("Incompatible dataset")
    for key in ("group", "image", "id"):
        if {x[key] for x in data["train"]} & {x[key] for x in data["holdout"]}:
            raise ValueError("Validation leakage")
    if "objective" in data and (data["objective"] != "paired-anchor-v1" or data.get("readout") != readout.VERSION):
        raise ValueError("Unknown adapter objective")
    if data.get("readout"):
        if data["readout"] not in readout.SUPPORTED or data.get("method") != "product-contrast-v3":
            raise ValueError("Unknown readout")
        # Keep the historical prefix guard even though v3 sees the full title.
        prefix = lambda x: readout.title(x["product"], "product-readout-v2")
        if {prefix(x) for x in data["train"]} & {prefix(x) for x in data["holdout"]}:
            raise ValueError("Short title leakage")
    if len(data["train"]) < 32 or len(data["holdout"]) < 8:
        raise ValueError("Insufficient material")


class Task:
    def __init__(self, tok, fields, method=None, readout_id=None):
        if method not in (None, "product-focus-v2", "product-contrast-v3"):
            raise ValueError("Unknown task method")
        self.head = None
        self.readout_id = readout_id
        self.method = method
        self.paired = method == "product-contrast-v3"
        self.focused = method is not None
        self.prompts = []
        self.tok = tok
        self.questions = []
        self.mask = []
        alphabet = "ABCDEFGH"
        indices = [self.encode(c) for c in alphabet]
        if any(len(ids) != 1 for ids in indices):
            raise ValueError("Tokenizer mismatch")
        self.tokens = mx.array([x[0] for x in indices])
        for name, title in zip(NAMES, TITLES):
            choices = fields[name]
            if not 2 <= len(choices) <= len(alphabet):
                raise ValueError("Invalid field")
            prompt = title + " " + " ".join(a + str(b) for a, b in zip(alphabet, choices))
            self.prompts.append(prompt)
            self.questions.append(self.encode("\n" + prompt + " 选择："))
            self.mask.append([0 if i < len(choices) else -1e6 for i in range(len(alphabet))])
        self.mask = mx.array(self.mask, dtype=mx.float32)

    def encode(self, text):
        return self.tok.encode(text, add_special_tokens=False)

    def sample(self, product):
        if self.head is not None:
            return readout.product_tokens(mx, self.encode, product, self.readout_id)
        if self.focused:
            full = self.readout_id == readout.VERSION
            if full:
                product = readout.title(product, self.readout_id)
            ids, ends = prompt_ids(product, TITLES, self.prompts, self.encode, self.paired, full=full)
            return mx.array([ids]), mx.array(ends)
        ids = self.encode("依据商品判断电商主图设计。每项仅选一个字母。商品：" + product[:72])
        ends = []
        for q in self.questions:
            ids.extend(q)
            ends.append(len(ids)-1)
        # No answers in the context, including earlier fields.
        return mx.array([ids]), mx.array(ends)

    def scores(self, model, x, ends):
        if self.head is not None:
            feature = readout.representation(mx, model, x, ends)
            return readout.logits(mx, self.head, feature) + self.mask
        hidden = mx.take(model.model(x)[0], ends, axis=0)
        logits = model.model.embed_tokens.as_linear(hidden) if model.args.tie_word_embeddings else model.lm_head(hidden)
        return mx.take(logits, self.tokens, axis=-1).astype(mx.float32) + self.mask

    def grade(self, model, items):
        model.eval()
        scores, losses = [], []
        for row in items:
            z = self.scores(model, *self.sample(row["product"]))
            val = nn.losses.cross_entropy(z, mx.array(row["y"]), reduction="mean")
            scores.append(np.asarray(z).copy())
            losses.append(val.item())
        scores = np.stack(scores)
        if not np.isfinite(scores).all() or not np.isfinite(losses).all():
            raise ValueError("Non-finite evaluation")
        return scores, float(np.mean(losses))


def load(model, folder):
    report = read(folder / "report.json")
    file = folder / "adapter.safetensors"
    if any(report.get(k) != v for k, v in BINDING.items()) or sha(file) != report["adapter"]:
        raise ValueError("Base, schema or adapter mismatch")
    params = mx.load(str(file))
    expected = dict(tree_flatten(model.trainable_parameters()))
    if expected.keys() != params.keys() or any(v.shape != expected[k].shape for k, v in params.items()):
        raise ValueError("Tensor mismatch")
    model.load_weights(list(params.items()), strict=False)
    model.eval()
    if fingerprint(snapshot(model)) != report["final"]:
        raise ValueError("Parameter replay mismatch")
    return report


def open_head(folder, task, data, report):
    if not data.get("readout") and not report.get("head"):
        return
    file = folder / "readout.safetensors"
    if (data.get("readout") not in readout.SUPPORTED or report["head"]["version"] != data["readout"] or
            sha(file) != report["head"]["sha"]):
        raise ValueError("Mismatched product readout")
    params = mx.load(str(file))
    if set(params) != {"center", "weights", "bias"} or params["weights"].shape != (params["center"].size, 56) or params["bias"].shape != (7, 8):
        raise ValueError("Invalid product readout")
    task.readout_id = data["readout"]
    task.head = params


def fit_head(folder, model, task, rows, strengths, version_id, recall):
    model.eval()
    features = []
    for row in rows:
        tokens, pos = readout.product_tokens(mx, task.encode, row["product"], version_id)
        features.append(np.asarray(readout.representation(mx, model, tokens, pos)).copy())
    params, selected = readout.fit(rows, features, strengths, recall, version_id)
    task.readout_id = version_id
    task.head = {name: mx.array(value) for name, value in params.items()}
    file = folder / "readout.safetensors"
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        temp = Path(tmp) / file.name
        mx.save_safetensors(str(temp), task.head)
        os.replace(temp, file)
    metadata = dict(sha=sha(file), version=version_id, rows=len(rows), tuning=selected, recall=len(recall),
                    parameters=sum(a.size for a in params.values()))
    return metadata, features


def choices(model, task, products):
    model.eval()
    answers = []
    for product in products:
        scores = task.scores(model, *task.sample(product))
        if not np.isfinite(np.asarray(scores)).all():
            raise ValueError("Non-finite scores")
        answers.append(mx.argmax(scores, axis=1).tolist())
    return answers


def train(folder, model, task, data):
    valid = data["holdout"]
    baseline, before = task.grade(model, valid)
    print("holdout before", before, flush=True)
    core["attach"](model)
    settings = read(folder / "settings.json")
    reference = None
    initial_scores = baseline
    parent = settings.get("parent")
    if parent:
        if not (len(parent) == 64 and all(c in "0123456789abcdef" for c in parent)):
            raise ValueError("Invalid parent")
        prior = ROOT / "runs" / parent
        loaded = load(model, prior)
        if sha(prior / "dataset.json") != loaded["dataset"]:
            raise ValueError("Invalid reference dataset")
        prev = read(prior / "dataset.json")
        prior_task = Task(task.tok, prev["fields"], prev.get("method"), prev.get("readout"))
        initial_scores = task.grade(model, valid)[0]
        open_head(prior, prior_task, prev, loaded)
        reference = prior_task.grade(model, valid)[0].argmax(-1).tolist()
    initial = snapshot(model)
    starting = folder / "initial.safetensors"
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        temp = Path(tmp) / starting.name
        mx.save_safetensors(str(temp), dict(tree_flatten(model.trainable_parameters())))
        os.replace(temp, starting)
    weights = mx.array(settings["focus"], dtype=mx.float32)
    anchored = data.get("objective") == "paired-anchor-v1"
    optimizer = optim.Adam(learning_rate=0.00002 if anchored else 0.00003)
    def supervised(z, truth, strength, initial):
        ce = nn.losses.cross_entropy(z, truth) * strength
        if anchored:
            # The paired rank term cannot see a common preference for one label.
            # Keep the absolute scores near their original training-only values.
            return 0.25 * ce + anchor_loss(mx, z, initial)
        return ce
    def objective(m, x, ends, truth, strength, initial):
        z = task.scores(m, x, ends)
        return (supervised(z, truth, strength, initial) * weights).mean()
    def paired_objective(m, left, right, mask):
        a = task.scores(m, left[0], left[1])
        b = task.scores(m, right[0], right[1])
        loss_a = supervised(a, left[2], left[3], left[4])
        loss_b = supervised(b, right[2], right[3], right[4])
        rank = ranking_loss(mx, a, b, left[2], right[2], mask)
        return ((loss_a + loss_b + rank * mx.sqrt(left[3] * right[3])) * weights).mean() / 2
    step = nn.value_and_grad(model, objective)
    pair_step = nn.value_and_grad(model, paired_objective)
    rows = list(data["train"])
    random.Random(42).shuffle(rows)
    strengths = balance(rows) if task.focused else [[r["weight"]] * len(NAMES) for r in rows]
    head, anchors = None, None
    if data.get("readout"):
        recall = [] if data["readout"] == "product-readout-v1" else settings["recall"]
        head, frozen = fit_head(folder, model, task, rows, strengths, data["readout"], recall)
        if anchored:
            anchors = mx.stack([readout.logits(mx, task.head, mx.array(x)) + task.mask for x in frozen])
            mx.eval(anchors)
            if not np.isfinite(np.asarray(anchors)).all():
                raise ValueError("Invalid frozen scores")
        del frozen
        # Hold the head fixed across the two evaluations. Only core LoRA tensors change.
        initial_scores, head["loss"] = task.grade(model, valid)
        head["predictions"] = initial_scores.argmax(-1).tolist()
        head["scoreHash"] = hashlib.sha256(initial_scores.tobytes()).hexdigest()
        print("trained product readout", head["parameters"], flush=True)
    # The head and its comparison stay fixed. Correct training-class errors
    # only in the adapter loss, with no compounding of per-example bonuses.
    if "classFocus" in settings:
        strengths = balance(rows, settings["classFocus"])
    def features(i):
        return (*task.sample(rows[i]["product"]), mx.array(rows[i]["y"]), mx.array(strengths[i]),
                anchors[i] if anchored else mx.array(0.0))
    model.train()
    history = []
    batches = list(product_pairs(rows)) if task.paired else [(i, None) for i in range(len(rows))]
    coverage = [0] * len(NAMES)
    seen = []
    for i, (left, right) in enumerate(batches):
        seen.append(left)
        if right is None:
            value, grads = step(model, *features(left))
        else:
            seen.append(right)
            mask = contrast_mask(rows[left], rows[right])
            coverage = [a + b for a, b in zip(coverage, mask)]
            value, grads = pair_step(model, features(left), features(right), mx.array(mask, dtype=mx.float32))
        optimizer.update(model, grads)
        mx.eval(model.trainable_parameters(), optimizer.state, value)
        history.append(value.item())
        if not math.isfinite(history[-1]):
            raise ValueError("Non-finite training")
        if i % 10 == 0:
            print("step", i+1, "of", len(batches), flush=True)
    if sorted(seen) != list(range(len(rows))):
        raise ValueError("Incomplete training pass")
    proof = measure(initial, snapshot(model), core["SCALE"])
    z, after = task.grade(model, valid)
    diagnostic = panel(rows, 64 if task.focused else 32)
    train_z, _ = task.grade(model, diagnostic)
    errors = (train_z.argmax(-1) != np.array([r["y"] for r in diagnostic])).mean(axis=0)
    weight = folder / "adapter.safetensors"
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        temp = Path(tmp) / weight.name
        mx.save_safetensors(str(temp), dict(tree_flatten(model.trainable_parameters())))
        os.replace(temp, weight)
    predicted = train_z.argmax(-1).tolist()
    checks = diagnostics(diagnostic, predicted)
    checks["panel"] = "coverage-v4" if anchored else ("ballot-v3" if head else "named-v2")
    checks["trainAnswers"] = [dict(image=row["image"], prediction=guess) for row, guess in zip(diagnostic, predicted)]
    runtime = {dep: version(dep) for dep in ("mlx", "mlx-lm", "numpy", "transformers")}
    runtime["python"] = ".".join(map(str, sys.version_info[:3]))
    report = dict(**BINDING, **proof, runtime=runtime, method=data.get("method"), diagnostics=checks, key=data["key"], adapter=sha(weight), parent=parent,
                  initialFile=sha(starting), dataset=sha(folder / "dataset.json"), settings=sha(folder / "settings.json"),
                  before=before, after=after, steps=len(history), examples=len(seen), contrasts=coverage, loss=history,
                  logitDelta=float(np.max(np.abs(z-initial_scores))), baseline=baseline.argmax(-1).tolist(),
                  reference=reference, predictions=z.argmax(-1).tolist(), trainError=errors.tolist(),
                  scoreHash=hashlib.sha256(z.tobytes()).hexdigest())
    if anchored:
        index = {row["image"]: i for i, row in enumerate(rows)}
        order = [index[row["image"]] for row in diagnostic]
        initial_panel = np.asarray(anchors)[order]
        checks["trainControl"] = initial_panel.argmax(-1).tolist()
        report["objective"] = data["objective"]
        report["anchorCount"] = len(rows)
        report["panelShift"] = float(np.abs(train_z - initial_panel).max())
    if head:
        report["head"] = head
    if settings.get("priorProducts"):
        report["priorAnswers"] = choices(model, task, settings["priorProducts"])
    write(folder / "report.json", report)
    print("holdout after", after, "changed", proof["changed"], flush=True)


def replay(folder, model, task, data):
    core["attach"](model)
    init = read(folder / "report.json")
    if init.get("parent"):
        parent = init["parent"]
        if not (len(parent) == 64 and all(c in "0123456789abcdef" for c in parent)):
            raise ValueError("Invalid parent")
        load(model, folder.parent / parent)
    starting = snapshot(model)
    open_head(folder, task, data, init)
    if task.head is not None:
        initial_scores, loss = task.grade(model, data["holdout"])
        head = init["head"]
        if (initial_scores.argmax(-1).tolist() != head["predictions"] or abs(loss - head["loss"]) > 1e-5 or
                hashlib.sha256(initial_scores.tobytes()).hexdigest() != head["scoreHash"]):
            raise ValueError("Readout control mismatch")
    if os.environ.get("COMMERCE_VAULT_ONLY") == "1" and "initialFile" not in init:
        mx.save_safetensors(str(folder / "reconstructed.safetensors"), dict(tree_flatten(model.trainable_parameters())))
    if data.get("objective"):
        rows = list(data["train"])
        random.Random(42).shuffle(rows)
        diagnostic = panel(rows, 64)
        if (init.get("objective") != data["objective"] or init.get("anchorCount") != len(rows) or
                [r["image"] for r in diagnostic] != [r["image"] for r in init["diagnostics"]["trainAnswers"]]):
            raise ValueError("Wrong training control")
        control = task.grade(model, diagnostic)[0]
        if control.argmax(-1).tolist() != init["diagnostics"]["trainControl"]:
            raise ValueError("Training anchors mismatch")
    report = load(model, folder)
    if data.get("objective"):
        actual_panel = task.grade(model, diagnostic)[0]
        if (actual_panel.argmax(-1).tolist() != [r["prediction"] for r in init["diagnostics"]["trainAnswers"]] or
                abs(float(np.abs(actual_panel - control).max()) - init["panelShift"]) > 1e-5):
            raise ValueError("Training diagnosis mismatch")
    if "initialFile" in report and sha(folder / "initial.safetensors") != report["initialFile"]:
        raise ValueError("Incorrect starting weights")
    recheck = measure(starting, snapshot(model), core["SCALE"])
    if any(recheck[k] != report[k] for k in ("initial", "final", "total", "changed", "perTensor")) or any(
            not math.isclose(recheck[k], report[k], rel_tol=1e-8) for k in ("delta", "effective")):
        raise ValueError("Cold weight audit failed")
    if report["dataset"] != sha(folder / "dataset.json") or report["settings"] != sha(folder / "settings.json"):
        raise ValueError("Changed training inputs")
    z, val = task.grade(model, data["holdout"])
    if z.argmax(-1).tolist() != report["predictions"] or abs(val-report["after"]) > 1e-5:
        raise ValueError("Cold start predictions changed")
    proof = dict(base=BASE, key=data["key"], adapter=report["adapter"], final=report["final"],
                 initial=recheck["initial"], changed=recheck["changed"], effective=recheck["effective"],
                 predictions=len(z), after=val, scoreHash=hashlib.sha256(z.tobytes()).hexdigest())
    if task.head is not None:
        proof["head"] = report["head"]["sha"]
        proof["logitDelta"] = float(np.max(np.abs(z - initial_scores)))
        if proof["logitDelta"] != report["logitDelta"] or proof["logitDelta"] <= 0:
            raise ValueError("Unverified core contribution")
    products = read(folder / "settings.json").get("priorProducts")
    if products:
        if choices(model, task, products) != report["priorAnswers"]:
            raise ValueError("Historical correction test changed after reload")
        proof["priorCount"] = len(products)
    write(folder / "replay.json", proof)
    print("verified independent reload", len(z), flush=True)


def main():
    mode, folder = sys.argv[1], Path(sys.argv[2]).resolve()
    data = read(folder / "dataset.json")
    check_data(data)
    verify_snapshot()
    mx.random.seed(42)
    model, tok = core["load_base"]()
    task = Task(tok, data["fields"], data.get("method"), data.get("readout"))
    if mode == "train":
        train(folder, model, task, data)
    elif mode == "replay":
        replay(folder, model, task, data)
    elif mode in ("predict", "compare"):
        products = json.load(sys.stdin)
        if (not isinstance(products, list) or not 0 < len(products) <= 128 or
                any(not isinstance(p, str) or not p.strip() for p in products)):
            raise ValueError("Invalid product batch")
        # Only names come in on stdin. Targets stay outside the inference process.
        output = dict(baseline=choices(model, task, products)) if mode == "compare" else {}
        core["attach"](model)
        if mode == "compare" and data.get("readout") == readout.VERSION:
            # Reuse the frozen head and the candidate's actual starting LoRA.
            # This includes an accepted parent when the candidate inherited one.
            init = read(folder / "report.json")
            if init.get("parent"):
                parent = init["parent"]
                if not (len(parent) == 64 and all(c in "0123456789abcdef" for c in parent)):
                    raise ValueError("Invalid reference")
                load(model, folder.parent / parent)
            if fingerprint(snapshot(model)) != init["initial"]:
                raise ValueError("Unverified control weights")
            open_head(folder, task, data, init)
            output["control"] = choices(model, task, products)
        report = load(model, folder)
        if sha(folder / "dataset.json") != report["dataset"]:
            raise ValueError("Changed task definition")
        open_head(folder, task, data, report)
        output.update(adapter=report["adapter"], decisions=choices(model, task, products))
        print(json.dumps(output), flush=True)
    else:
        raise ValueError("Unknown operation")


if __name__ == "__main__":
    main()
