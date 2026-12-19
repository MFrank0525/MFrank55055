"""Measure adapter values rather than metadata, file timestamps or training intent."""
import hashlib
import math
import numpy as np
import mlx.core as mx
from mlx.utils import tree_flatten


def snapshot(model):
    params = dict(tree_flatten(model.trainable_parameters()))
    if not params or any(not k.endswith(("lora_a", "lora_b")) for k in params):
        raise ValueError("Unfrozen base parameters")
    return {k: np.asarray(v.astype(mx.float32)).copy() for k, v in sorted(params.items())}


def fingerprint(params):
    h = hashlib.sha256()
    for name, a in sorted(params.items()):
        if not np.isfinite(a).all():
            raise ValueError("Non-finite adapter")
        h.update((name + str(a.shape)).encode())
        h.update(a.tobytes())
    return h.hexdigest()


def measure(initial, final, scale):
    if initial.keys() != final.keys() or any(initial[k].shape != v.shape for k, v in final.items()):
        raise ValueError("Inconsistent adapter layout")
    changes, squared, effective = {}, 0.0, 0.0
    for k, v in final.items():
        a = initial[k]
        changes[k] = int(np.count_nonzero(v != a))
        squared += float(np.sum((v.astype(np.float64) - a)**2))
        if k.endswith("lora_a"):
            b = k[:-1] + "b"
            # ||A1 B1 - A0 B0||_F without materialising a dense model projection.
            left = np.concatenate((v, a), 1).astype(np.float64)
            right = np.concatenate((final[b], -initial[b]), 0).astype(np.float64)
            effective += float(np.sum((left.T @ left) * (right @ right.T))) * scale**2
    if not sum(changes.values()) or not (effective > 0 and math.isfinite(effective)):
        raise ValueError("No effective LoRA update")
    return dict(initial=fingerprint(initial), final=fingerprint(final), tensors=len(final),
                total=sum(v.size for v in final.values()), changed=sum(changes.values()),
                delta=math.sqrt(squared), effective=math.sqrt(effective), perTensor=changes)
