"""Private, per-run optimizer snapshots. No published or archived weight lives here."""
import hashlib
import json
import math
import os
from pathlib import Path
import re

import mlx.core as mx
from mlx.utils import tree_flatten, tree_map_with_path
import numpy as np
from commerce_objective import product_pairs

VERSION = "verified-v1"
INTERVAL = 8


class CheckpointError(ValueError):
    pass


def bind_parent(settings, loaded):
    if settings.get("continuation") != VERSION:
        return
    parent = settings.get("parent")
    if settings.get("incumbent") not in (None, parent):
        raise ValueError("Incumbent comparison mismatch")
    if parent is None:
        if loaded is not None or any(settings.get(k) is not None for k in ("parentFinal", "parentAdapter", "updateImages")):
            raise ValueError("Unexpected parent evidence")
        return
    expected = (parent, settings.get("parentAdapter"), settings.get("parentFinal"))
    if (not loaded or not all(isinstance(x, str) and re.fullmatch("[0-9a-f]{64}", x) for x in expected)
            or expected != (loaded.get("key"), loaded.get("adapter"), loaded.get("final"))):
        raise ValueError("Unverified parent binding")


def update_batches(original, shuffled, settings, paired):
    """Map gradient pairs to full-pool indices. Preserve the full control and training panels."""
    if "rehearsal" in settings and (settings["rehearsal"] != "verified-recall-v1"
                                    or not settings.get("parentHead") or "updateImages" not in settings
                                    or not isinstance(settings.get("recall"), list)):
        raise ValueError("Invalid rehearsal plan")
    if "updateImages" not in settings:
        return list(product_pairs(shuffled)) if paired else [(i, None) for i in range(len(shuffled))]
    images = settings["updateImages"]
    if (settings.get("continuation") != VERSION or not paired or not settings.get("parent")
            or not isinstance(images, list) or not images or not all(isinstance(x, str) for x in images)):
        raise ValueError("Invalid update subset")
    chosen = set(images)
    slots = [i for i, row in enumerate(shuffled) if row["image"] in chosen]
    if (len(chosen) != len(images) or len(slots) != len(images)
            or images != [row["image"] for row in original if row["image"] in chosen]):
        raise ValueError("Unverified update images")
    if "rehearsal" in settings:
        dims = {row["image"]: len(row["y"]) for row in original if row["image"] in chosen}
        seen = set()
        for item in settings["recall"]:
            if (not isinstance(item, list) or len(item) != 2 or not isinstance(item[0], str)
                    or type(item[1]) is not int or not 0 <= item[1] < dims.get(item[0], 0)
                    or tuple(item) in seen):
                raise ValueError("Unverified or omitted correction")
            seen.add(tuple(item))
    return [(slots[a], None if b is None else slots[b]) for a, b in product_pairs([shuffled[i] for i in slots])]


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def seal(header, tensors):
    # Tensor values and names are stable across restarts even when serialization order changes.
    h = hashlib.sha256(header.encode())
    for name, t in sorted(tensors.items()):
        value = np.asarray(t)
        if not np.isfinite(value).all():
            raise ValueError("Non-finite checkpoint tensor")
        h.update(encode([name, str(t.dtype), t.shape]).encode())
        h.update(value.tobytes())
    return h.hexdigest()


def tensors(model, optimizer):
    result = {"rng": mx.random.state[0]}
    for name, tree in (("lora", model.trainable_parameters()), ("adam", optimizer.state)):
        result.update((name + "." + k, v) for k, v in tree_flatten(tree))
    return result


class Checkpoint:
    def __init__(self, file, signature, steps):
        self.file = Path(file)
        self.binding = hashlib.sha256(encode([VERSION, signature, steps]).encode()).hexdigest()
        self.steps = steps
        self.rejected = False

    def resume(self, model, optimizer):
        quarantine = self.file.with_suffix(".rejected")
        self.rejected = quarantine.exists()
        try:
            losses = self.restore(model, optimizer)
        except CheckpointError:
            # Only input checks can fail here. Leave model/Adam mutation errors fatal.
            os.replace(self.file, quarantine)
            self.rejected = True
            print("Quarantined invalid checkpoint, restarting from verified origin", flush=True)
            return []
        if losses:
            print("Restored Adam step", len(losses), "of", self.steps, flush=True)
        return losses

    def save(self, model, optimizer, losses):
        step = optimizer.step.item()
        if step != len(losses) or not 0 < step <= self.steps:
            raise ValueError("Incorrect saved Adam step")
        header = encode(dict(binding=self.binding, step=step, losses=losses))
        arrays = tensors(model, optimizer)
        metadata = dict(header=header, seal=seal(header, arrays))
        self.file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        # One owner per run. A hard stop during a write leaves the last commit intact.
        staging = self.file.with_suffix(".writing.safetensors")
        mx.save_safetensors(str(staging), arrays, metadata)
        with staging.open("rb") as stream:
            os.fsync(stream.fileno())
        os.replace(staging, self.file)

    def restore(self, model, optimizer):
        if not self.file.exists():
            return []
        try:
            expected = tensors(model, optimizer)
            with self.file.open("rb") as stream:
                size = int.from_bytes(stream.read(8), "little")
            if (not 0 < size <= 524288 or
                    8 + size + sum(t.nbytes for t in expected.values()) != self.file.stat().st_size):
                raise ValueError("Incorrect safetensors size")
            arrays, metadata = mx.load(str(self.file), return_metadata=True)
            header = metadata["header"]
            state = json.loads(header)
            losses = state["losses"]
            if (self.binding != state["binding"] or type(state["step"]) is not int
                    or not isinstance(losses, list) or not 0 < state["step"] == len(losses) <= self.steps
                    or not all(type(v) in (int, float) and math.isfinite(v) for v in losses)
                    or arrays.keys() != expected.keys() or any(
                        t.shape != arrays[k].shape or t.dtype != arrays[k].dtype for k, t in expected.items())
                    or metadata["seal"] != seal(header, arrays) or arrays["adam.step"].item() != len(losses)
                    or arrays["adam.learning_rate"].item() != optimizer.learning_rate.item()):
                raise ValueError("Checkpoint does not match run")
        except (ValueError, TypeError, KeyError, RuntimeError, OverflowError) as exc:
            raise CheckpointError("Invalid training checkpoint") from exc
        # Do not mutate live state until the entire file has been checked.
        state = tree_map_with_path(lambda name, _: arrays["adam." + name], optimizer.state)
        model.load_weights([(k[5:], v) for k, v in arrays.items() if k.startswith("lora.")], strict=False)
        optimizer.state = state
        mx.random.state[0][...] = arrays["rng"]
        return losses
