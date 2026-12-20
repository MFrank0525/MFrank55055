"""Local-only scene adapter for the verified Ollama Qwen 3.6 snapshot."""
import os
os.environ["HF_HUB_OFFLINE"]="1"
os.environ["TOKENIZERS_PARALLELISM"]="false"
import json, hashlib, argparse, tempfile
from pathlib import Path
import mlx.core as mx
import mlx.nn as nn
import mlx.optimizers as optim
from mlx.utils import tree_flatten
from mlx_lm.models.qwen3_5_moe import Model, ModelArgs
from mlx_lm.tuner.lora import LoRALinear
from mlx_lm import generate
from mlx_lm.sample_utils import make_sampler
from transformers import AutoTokenizer

ROOT=Path.home()/"MFrank55055-scene-models"
BASE="ea74e05c0c271485864cebc537b70e9af425b60ad29603063c46f81fec29a318"
RETAINED=Path.home()/"MFrank55055-commerce-vault"/"bases"/BASE
BASE_DIR=RETAINED if os.environ.get("COMMERCE_VAULT_ONLY")=="1" or not (ROOT/BASE).is_dir() else ROOT/BASE
def sha(data):
    return hashlib.sha256(data).hexdigest()

MANIFEST=Path("manifests/registry.ollama.ai/library/qwen3.6/35b-a3b")

def verified_manifest():
    spec=(BASE_DIR/MANIFEST).read_bytes()
    if sha(spec)!=BASE: raise ValueError("Wrong model snapshot")
    return json.loads(spec)

def load_base():
    spec=verified_manifest()
    model_files={}
    weights={}
    for row in spec["layers"]:
        name=row.get("name","")
        file=BASE_DIR/"blobs"/row["digest"].replace(":","-")
        if name in ["config.json","tokenizer_config.json","tokenizer.json","generation_config.json","vocab.json"]:
            model_files[name]=file
        if not name.startswith("model.language_model.") and name!="lm_head.weight": continue
        if file.stat().st_size!=row["size"]: raise ValueError("Damaged tensor")
        tensors=mx.load(str(file),format="safetensors")
        for k,v in tensors.items():
            if k.endswith(".scale"):
                base=k.removesuffix(".scale").removesuffix(".weight")
                if base.endswith(".experts.gate_up_proj"):
                    gate,up=mx.split(v,2,axis=-2)
                    prefix=base.removesuffix(".experts.gate_up_proj")
                    weights[prefix+".switch_mlp.gate_proj.scales"]=gate
                    weights[prefix+".switch_mlp.up_proj.scales"]=up
                    continue
                k=base.replace(".experts.down_proj",".switch_mlp.down_proj")+".scales"
            weights[k]=v
    config=json.loads(model_files["config.json"].read_text())
    with tempfile.TemporaryDirectory() as tmp:
        for name,file in model_files.items():
            (Path(tmp)/name).symlink_to(file)
        tokenizer=AutoTokenizer.from_pretrained(tmp,local_files_only=True,trust_remote_code=False)
    model=Model(ModelArgs.from_dict(config))
    weights=model.sanitize(weights)
    def quant(path,module):
        if path+".scales" not in weights:return False
        if path.endswith("lm_head"):return dict(group_size=32,bits=8,mode="mxfp8")
        return dict(group_size=16,bits=4,mode="nvfp4")
    nn.quantize(model,class_predicate=quant)
    model.load_weights(list(weights.items()),strict=True)
    model.eval()
    model.freeze()
    mx.eval(model.parameters())
    print("Base loaded",flush=True)
    return model.language_model,tokenizer

def encode(tok,prompt):
    return tok.apply_chat_template([{"role":"user","content":prompt}],tokenize=False,add_generation_prompt=True,enable_thinking=False)

def infer(model,tok,prompt,max_tokens=230):
    return generate(model,tok,prompt=encode(tok,prompt),max_tokens=max_tokens,sampler=make_sampler(temp=0.0))

TARGETS=("q_proj","v_proj","o_proj")
LAYERS=(35,39)
RANK=8
SCALE=8.0

def attach(model):
    for i in LAYERS:
        attn=model.model.layers[i].self_attn
        for key in TARGETS:
            setattr(attn,key,LoRALinear.from_base(getattr(attn,key),r=RANK,scale=SCALE))
    params=tree_flatten(model.trainable_parameters())
    if len(params)!=len(TARGETS)*len(LAYERS)*2 or any(not k.endswith(("lora_a","lora_b")) for k,v in params):
        raise ValueError("Unexpected trainable weights")
    print("Trainable",sum(x.size for _,x in params),flush=True)

def rows(d,split):
    out=[]
    for line in (d/(split+".jsonl")).read_text().splitlines():
        a,b=json.loads(line)["messages"]
        if a["role"]!="user" or b["role"]!="assistant":raise ValueError("Invalid training data")
        json.loads(b["content"])
        out.append((a["content"],b["content"]))
    if not out:raise ValueError("Need both train and holdout products")
    return out

def sample(tok,row):
    prompt,answer=row
    prefix=tok.encode(encode(tok,prompt),add_special_tokens=False)
    ids=prefix+tok.encode(answer,add_special_tokens=False)+[tok.eos_token_id]
    if len(ids)>4096:raise ValueError("Sample too long")
    return mx.array([ids]),len(prefix)-1

def loss(model,x,start):
    logits=model(x[:,:-1])[:,start:,:].astype(mx.float32)
    return nn.losses.cross_entropy(logits,x[:,start+1:],reduction="mean")

def evaluate(model,data):
    return sum(loss(model,*r).item() for r in data)/len(data)

def train(model,tok,d,scene=None):
    import random,math
    train_rows,valid_rows=rows(d,"train"),rows(d,"holdout")
    train_data=[sample(tok,r) for r in train_rows]
    valid=[sample(tok,r) for r in valid_rows]
    files=["train.jsonl","holdout.jsonl"]
    needs=None
    if (d/"need-train.jsonl").exists() or (d/"need-holdout.jsonl").exists():
        # A separate title-only task with one answer per distinct product.
        # The original scene probes and scene loss stay comparable.
        study,exam=rows(d,"need-train"),rows(d,"need-holdout")
        if not study or not exam or {q for q,_ in study} & {q for q,_ in exam}:
            raise ValueError("Missing or overlapping need tasks")
        train_data.extend(sample(tok,row) for row in study)
        files.extend(["need-train.jsonl","need-holdout.jsonl"])
        prompts=[q for q,_ in exam[:5]]
        needs=dict(train=len(study),holdout=len(exam),probe=prompts,
                   baseline=[infer(model,tok,q,96) for q in prompts])
    adapted=ROOT/"adapters"
    adapted.mkdir(exist_ok=True)
    before=evaluate(model,valid)
    print("Baseline loss",before,flush=True)
    probe=[row[0] for row in valid_rows[:5]]
    baseline=[infer(model,tok,p) for p in probe]
    base_output=baseline[0]
    print("Before",base_output,flush=True)
    from weight_audit import snapshot,measure,fingerprint
    parent=scene.get("parent") if scene else None
    if parent:
        if not needs:raise ValueError("Parent requires both scene tasks")
        prior=restore_adapter(model,parent["adapter"])
        if (not prior.get("scene",{}).get("scope") or prior.get("final")!=parent["final"]
                or prior["adapter"]!=parent["adapter"] or not prior.get("needs")
                or prior["rank"]!=RANK or prior["scale"]!=SCALE
                or tuple(prior["targets"])!=TARGETS or tuple(prior["layers"])!=LAYERS):
            raise ValueError("Incompatible scene parent")
        # Identical unseen prompts, first on the unmodified base above,
        # then on the verified incumbent, and finally on the child.
        control=dict(loss=evaluate(model,valid),scenes=[infer(model,tok,p) for p in probe],
                     needs=[infer(model,tok,p,96) for p in needs["probe"]])
    else:
        attach(model)
    initial=snapshot(model)
    if parent and fingerprint(initial)!=parent["final"]:
        raise ValueError("Scene parent fingerprint changed")
    optimizer=optim.Adam(learning_rate=0.00003)
    step=nn.value_and_grad(model,loss)
    history=[]
    rng=random.Random(42)

    with tempfile.TemporaryDirectory(dir=adapted) as tmp:
        target=Path(tmp)/"adapter.safetensors"
        for epoch in range(1):
            rng.shuffle(train_data)
            model.train()
            for i,(x,start) in enumerate(train_data):
                value,grads=step(model,x,start)
                optimizer.update(model,grads)
                mx.eval(model.trainable_parameters(),optimizer.state,value)
                if not math.isfinite(value.item()):raise ValueError("Non-finite loss")
                history.append(value.item())
                print("Step",len(history),history[-1],flush=True)
            model.eval()
            mx.save_safetensors(str(target),dict(tree_flatten(model.trainable_parameters())))
        after=evaluate(model,valid)
        if not math.isfinite(after):raise ValueError("Non-finite holdout")
        key=sha(target.read_bytes())
        predictions=[infer(model,tok,p) for p in probe]
        if needs:
            needs["predictions"]=[infer(model,tok,q,96) for q in needs["probe"]]
        proof=measure(initial,snapshot(model),SCALE)
        report=dict(**proof,base=BASE,adapter=key,rank=RANK,scale=SCALE,targets=TARGETS,layers=LAYERS,
                    learning_rate=0.00003,epochs=1,train=len(train_rows),holdout=len(valid),loss=history,before=before,after=after,
                    prompt=valid_rows[0][0],base_output=base_output,output=predictions[0],probe=probe,baseline=baseline,predictions=predictions,
                    dataset=str(d),files={name:sha((d/name).read_bytes()) for name in files},
                    status="experimental")
        if needs:
            report["needs"]=needs
        if scene:
            report["scene"]=scene
        if parent:
            report["control"]=control
        (Path(tmp)/"manifest.json").write_text(json.dumps(report,ensure_ascii=False,indent=2))
        dest=adapted/key
        if not dest.exists():Path(tmp).rename(dest)
        receipt=d/("trained."+str(os.getpid())+".tmp")
        receipt.write_text(json.dumps({"key":key}))
        receipt.replace(d/"trained.json")
        print("Adapter",key,"Holdout",before,after,report["output"])

def restore_adapter(model,key):
    import re
    if not re.fullmatch("[a-f0-9]{64}",key):raise ValueError("Invalid adapter")
    d=ROOT/"adapters"/key
    report=json.loads((d/"manifest.json").read_text())
    weights=d/"adapter.safetensors"
    if report["base"]!=BASE or report["adapter"]!=key or sha(weights.read_bytes())!=key:raise ValueError("Adapter mismatch")
    attach(model)
    params=mx.load(str(weights))
    expected=dict(tree_flatten(model.trainable_parameters()))
    if expected.keys()!=params.keys() or any(v.shape!=expected[k].shape for k,v in params.items()):
        raise ValueError("Unexpected parameter shapes")
    model.load_weights(list(params.items()),strict=False)
    model.eval()
    if "final" in report:
        from weight_audit import snapshot,fingerprint
        if fingerprint(snapshot(model))!=report["final"]:raise ValueError("Parameter replay mismatch")
    return report

def reload_adapter(model,tok,key,prompt):
    report=restore_adapter(model,key)
    output=infer(model,tok,prompt or report["prompt"])
    print(output)
    if not prompt and output!=report["output"]:raise ValueError("Reload changed prediction")

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--train",type=Path)
    group.add_argument("--adapter")
    group.add_argument("--check",action="store_true")
    parser.add_argument("--prompt")
    parser.add_argument("--scene",type=json.loads)
    parser.add_argument("--compare",type=Path)
    parser.add_argument("--batch", action="store_true")
    args=parser.parse_args()
    if args.check:
        spec=verified_manifest()
        store=Path(os.environ.get("OLLAMA_MODELS","~/.ollama/models")).expanduser()
        if sha((store/MANIFEST).read_bytes())!=BASE:raise ValueError("Local Ollama manifest differs from training snapshot")
        layers=[spec["config"],*spec["layers"]]
        for layer in layers:
            file=BASE_DIR/"blobs"/layer["digest"].replace(":","-")
            if file.stat().st_size!=layer["size"]:raise ValueError("Damaged snapshot")
        print(json.dumps({"digest":BASE,"layers":len(layers)}))
        raise SystemExit(0)
    mx.random.seed(42)
    model,tok=load_base()
    if args.train:train(model,tok,args.train.resolve(),args.scene)
    elif args.batch:
        import sys
        payload=json.load(sys.stdin)
        prompts=payload["prompts"]
        if not isinstance(prompts,list) or not 1<=len(prompts)<=30 or not all(isinstance(p,str) and len(p)<=2500 for p in prompts):
            raise ValueError("Invalid batch")
        before=[infer(model,tok,p) for p in prompts] if payload["exam"] else []
        reload_adapter(model,tok,args.adapter,None)
        predictions=[infer(model,tok,p) for p in prompts]
        print(json.dumps(dict(adapter=args.adapter,before=before,after=predictions),ensure_ascii=False))
    elif args.compare:
        payload=json.loads(args.compare.read_text())
        prompts=payload["prompts"]
        if not isinstance(prompts,list) or len(prompts)!=5:raise ValueError("Expected five comparison prompts")
        before=[infer(model,tok,p) for p in prompts]
        reload_adapter(model,tok,args.adapter,None)
        after=[infer(model,tok,p) for p in prompts]
        dest=ROOT/"comparisons"/(sha(args.compare.read_bytes()+args.adapter.encode())+".json")
        dest.parent.mkdir(exist_ok=True)
        dest.write_text(json.dumps(dict(adapter=args.adapter,**payload,before=before,after=after),ensure_ascii=False,indent=2))
        print(dest)
    else:reload_adapter(model,tok,args.adapter,args.prompt)
