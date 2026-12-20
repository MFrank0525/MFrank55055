"""Offline CPU-only checks with tiny synthetic tensors and a disposable run directory."""
import hashlib
import importlib.util
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from commerce_continuation import Checkpoint, update_batches, bind_parent
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
from mlx.utils import tree_flatten
import numpy as np

mx.set_default_device(mx.cpu)


def rejected(fn):
    try:
        fn()
    except ValueError:
        return
    raise AssertionError("Invalid input accepted")


def key(n):
    return hashlib.sha256(str(n).encode()).hexdigest()


rows = [dict(image=key(i), group=i % 4, product=str(i), y=[i % 3] * 7) for i in range(36)]
updates = [r["image"] for r in rows[1::2]]
settings = dict(continuation="verified-v1", parent=key(-1), parentAdapter=key(-2), parentFinal=key(-3),
                incumbent=None, updateImages=updates)
parent = dict(key=key(-1), adapter=key(-2), final=key(-3))
bind_parent(settings, parent)
for changes in [dict(parentAdapter=key(-5)), dict(parentFinal=key(-6)), dict(parent=key(-8)), dict(incumbent=key(-9))]:
    rejected(lambda: bind_parent({**settings, **changes}, parent))
shuffled = rows[::-1]
pairs = update_batches(rows, shuffled, settings, True)
assert len(pairs) == len(updates) // 2
assert sorted(shuffled[i]["image"] for pair in pairs for i in pair) == sorted(updates)
assert len(update_batches(rows, shuffled, {}, True)) == 18
review = dict(settings, rehearsal="verified-recall-v1", recall=[[updates[0], 1], [updates[0], 3]], parentHead=key(-7))
assert update_batches(rows, shuffled, review, True) == pairs
for bad in ([[key(0), 1]], [[updates[0], 7]], [[updates[0], 1]] * 2, None):
    rejected(lambda: update_batches(rows, shuffled, dict(review, recall=bad), True))
rejected(lambda: update_batches(rows, shuffled, dict(review, rehearsal="unknown"), True))
for bad in ([], None, updates[::-1], updates + updates, [key(-4)]):
    rejected(lambda: update_batches(rows, shuffled, {**settings, "updateImages": bad}, True))
rejected(lambda: update_batches(rows, shuffled, {**settings, "parent": None}, True))


class Tiny(nn.Module):
    def __init__(self):
        super().__init__()
        # Include empty frozen layer slots, as in a sparsely adapted transformer.
        self.layers = [{}, {"lora_a": mx.ones((4, 2)), "lora_b": mx.zeros((2, 3))}]


def fresh():
    model = Tiny()
    opt = optim.Adam(learning_rate=0.00002)
    opt.init(model.trainable_parameters())
    return model, opt


def advance(model, opt, losses, end):
    for i in range(len(losses), end):
        # Deterministic synthetic gradients, with changing signs and magnitudes.
        g = (-1.0)**i * (1 + i % 7)
        opt.update(model, {"layers": [{}, {"lora_a": mx.full((4, 2), g), "lora_b": mx.full((2, 3), g / 5)}]})
        mx.eval(model.trainable_parameters(), opt.state)
        losses.append(mx.sum(model.layers[1]["lora_a"]).item())


def values(model, opt):
    return {k: np.asarray(v).copy() for k, v in tree_flatten([model.trainable_parameters(), opt.state])}


with tempfile.TemporaryDirectory() as tmp:
    file = Path(tmp) / "state.safetensors"
    signature = dict(dataset=key(10), settings=key(11), initial=key(12), head=key(13), runtime="dummy")
    saved = Checkpoint(file, signature, 19)
    full, direct = fresh(), []
    advance(*full, direct, 19)
    stop, history = fresh(), []
    assert saved.restore(*stop) == []
    advance(*stop, history, 8)
    saved.save(*stop, history)
    expected_random = mx.random.uniform(shape=(7,)).tolist()
    state = file.read_bytes()
    # Simulate interruption after more steps but before the next durable write.
    advance(*stop, history, 11)
    for prop in signature:
        target = fresh()
        stale = Checkpoint(file, {**signature, prop: "changed"}, 19)
        rejected(lambda: stale.restore(*target))
        assert target[1].step.item() == 0
    for corrupt in [state[:25], b"\xff" * 16, state[:-1] + bytes([state[-1] ^ 1])]:
        file.write_bytes(corrupt)
        target = fresh()
        rejected(lambda: saved.restore(*target))
        assert target[1].step.item() == 0
    file.write_bytes(state)
    resumed = fresh()
    history = saved.restore(*resumed)
    assert mx.random.uniform(shape=(7,)).tolist() == expected_random
    assert history == direct[:8] and resumed[1].step.item() == 8
    advance(*resumed, history, 19)
    assert history == direct
    saved.save(*resumed, history)
    last = fresh()
    assert saved.restore(*last) == direct
    a, b = values(*full), values(*last)
    assert a.keys() == b.keys()
    for k in a:
        np.testing.assert_array_equal(a[k], b[k])
    file.write_bytes(state[:65])
    initial = fresh()
    assert saved.resume(*initial) == [] and saved.rejected
    assert initial[1].step.item() == 0 and not file.exists() and file.with_suffix(".rejected").exists()
print("Commerce CPU continuation, exact Adam recovery, input binding and subset mapping passed")


class ToyAdapter(nn.Module):
    """Same LoRA interface and loss code, eight hidden channels and no pretrained weights."""
    def __init__(self):
        super().__init__()
        self.args = SimpleNamespace(tie_word_embeddings=False)
        self.lora_a = mx.arange(16, dtype=mx.float32).reshape((8, 2)) / 16
        self.lora_b = mx.zeros((2, 8))

    def model(self, x):
        state = mx.sin(x[..., None] * (1 + mx.arange(8)) * 0.1)
        return state + state @ self.lora_a @ self.lora_b

    def lm_head(self, x):
        return mx.tile(x, (1, 4))


class Tokens:
    def encode(self, text, **kwargs):
        return [ord(x) % 32 for x in text]


with tempfile.TemporaryDirectory() as tmp:
    core = dict(ROOT=Path(tmp), BASE=key("synthetic-base"), RANK=2, SCALE=1.0,
                LAYERS=[1], TARGETS=["fixture"], attach=lambda model: None)
    spec = importlib.util.spec_from_file_location("fixture", Path(__file__).with_name("commerce-lora.py"))
    trainer = importlib.util.module_from_spec(spec)
    with patch("runpy.run_path", return_value=core):
        spec.loader.exec_module(trainer)
    fields = {k: ["one", "two", "three"] for k in trainer.NAMES}
    pool = [dict(r, weight=1, id=i) for i, r in enumerate(rows)]
    holdout = [dict(r, id=i+100, image=key(i+100), group=i+100, product="item" + r["product"])
               for i, r in enumerate(pool[:8])]
    data = dict(train=pool, fields=fields, readout=trainer.readout.VERSION, method="product-contrast-v3",
                objective="paired-anchor-v1", holdout=holdout, base=core["BASE"], schema=trainer.VERSION)
    trainer.check_data(data)

    def execute(folder, mode):
        model = ToyAdapter()
        task = trainer.Task(Tokens(), fields, data["method"], data["readout"])
        mode(folder, model, task, trainer.read(folder / "dataset.json"))

    def run(n, settings):
        folder = Path(tmp) / "commerce" / "runs" / key(n)
        folder.mkdir(parents=True)
        trainer.write(folder / "dataset.json", {**data, "key": key(n)})
        trainer.write(folder / "settings.json", dict(settings, focus=[1] * 7, recall=[]))
        return folder

    # A pre-continuation parent remains cold-replayable.
    parent = run(-1, dict(parent=None))
    execute(parent, trainer.train)
    execute(parent, trainer.replay)
    prior = trainer.read(parent / "report.json")
    plan = dict(settings, parentAdapter=prior["adapter"], parentFinal=prior["final"])
    # A later child must start with the exact classifier even when its
    # supervised labels have changed. The original head is never overwritten.
    held = run(3, {**plan, "parentHead": prior["head"]["sha"]})
    updated = trainer.read(held / "dataset.json")
    updated["train"][0]["y"] = [2] * 7
    trainer.write(held / "dataset.json", updated)
    execute(held, trainer.train)
    fitted = trainer.read(held / "report.json")
    assert fitted["head"]["sha"] == prior["head"]["sha"] == trainer.sha(held / "readout.safetensors")
    assert fitted["head"]["inherited"] == prior["key"] and fitted["head"]["predictions"] == fitted["reference"]
    execute(held, trainer.replay)
    poisoned = run(4, {**plan, "parentHead":key("wrong")})
    rejected(lambda: execute(poisoned, trainer.train))
    straight = run(0, plan)
    execute(straight, trainer.train)
    expected = trainer.read(straight / "report.json")
    target = run(1, plan)
    write_checkpoint = Checkpoint.save

    def simulate_yield(self, *args):
        write_checkpoint(self, *args)
        raise InterruptedError()

    with patch.object(Checkpoint, "save", simulate_yield):
        try:
            execute(target, trainer.train)
            raise AssertionError("Expected preemption")
        except InterruptedError:
            assert not (target / "report.json").exists()
    execute(target, trainer.train)
    actual = trainer.read(target / "report.json")
    assert actual["resumedSteps"] == 8 and not actual["checkpointRejected"]
    assert actual["initial"] == prior["final"] and actual["reference"] == prior["predictions"]
    assert actual["examples"] == len(updates) and actual["steps"] == 9 and actual["updateImages"] == updates
    assert actual["anchorCount"] == actual["head"]["rows"] == len(pool)
    for field in ("final", "changed", "loss", "scoreHash", "diagnostics", "contrasts", "reference", "predictions"):
        assert actual[field] == expected[field], field
    execute(target, trainer.replay)
    proof = trainer.read(target / "replay.json")
    assert proof["parentFinal"] == prior["final"]
    assert proof["referenceHash"] == key(json.dumps(prior["predictions"], separators=(",", ":")))
    trainer.write(target / "report.json", {**actual, "contrasts": [-1] * 7})
    rejected(lambda: execute(target, trainer.replay))
    actual["reference"][0][0] = -1
    trainer.write(target / "report.json", actual)
    rejected(lambda: execute(target, trainer.replay))
print("Inherited LoRA, gradient subset, full controls, interrupted pass and cold parent replay passed")
