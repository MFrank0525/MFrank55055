"""Fit seven independent discriminative heads using training products only."""
from collections import Counter
import unicodedata
import numpy as np

VERSION = "product-readout-v3"
LEGACY = ("product-readout-v1", "product-readout-v2")
SUPPORTED = (*LEGACY, VERSION)


def title(value, version=VERSION):
    """Versioned model input. Long titles keep the trailing specification."""
    normalized = unicodedata.normalize("NFKC", value).strip()
    if version in LEGACY:
        return normalized[:16]
    if version != VERSION:
        raise ValueError("Unknown readout")
    return normalized if len(normalized) <= 120 else normalized[:77] + "..." + normalized[-40:]


def folds(rows):
    counts = Counter(row["group"] for row in rows)
    if len(counts) < 4:
        raise ValueError("Too few training groups")
    loads = [0] * 4
    index = {}
    for group in sorted(counts, key=lambda g: (-counts[g], g)):
        part = loads.index(min(loads))
        index[group] = part
        loads[part] += counts[group]
    return np.array([index[row["group"]] for row in rows])


def unit(x):
    return x / np.maximum(np.linalg.norm(x, axis=-1, keepdims=True), 1e-7)


def coefficients(kernel, y, weights, penalty):
    prior = np.average(y, axis=0, weights=weights)
    a = np.linalg.solve(kernel + np.diag(penalty / weights), y - prior)
    return a, prior


def constrain(weights, prior, x, kernel, y, indices):
    """Smallest margin update along directions with low effect on the other training rows."""
    if not indices:
        return weights
    # Project against the training covariance, so related but already learned products
    # move much less. The only saved predictor is a linear map, never a title lookup.
    targets = x[indices]
    projection = targets - np.linalg.solve(kernel + 0.2 * np.eye(len(x)), x @ targets.T).T @ x
    norm = np.maximum((targets * projection).sum(axis=1), 1e-6)
    direction = projection / norm[:, None]
    result = weights.copy()
    for _ in range(8):
        for i, row in enumerate(indices):
            z = x[row] @ result + prior
            right = y[row]
            zright = z[right]
            z[right] = -np.inf
            other = z.argmax()
            correction = max(0.0, 0.4 - zright + z[other]) / 2
            if correction:
                delta = direction[i] * correction
                delta *= min(1.0, 0.75 / max(1e-7, np.linalg.norm(delta)))
                result[:, right] += delta
                result[:, other] -= delta
    return result


def fit(rows, features, strengths, recall=(), version=VERSION):
    # All seven heads use the same semantic features, but different targets,
    # evidence weights, regularization and offsets. No lookup table at inference.
    split = folds(rows)
    x = np.asarray(features, dtype=np.float64)
    labels = np.asarray([row["y"] for row in rows])
    weights = np.asarray(strengths, dtype=np.float64)
    if (x.ndim != 2 or len(x) != len(rows) or labels.shape != (len(x), 7) or
            weights.shape != labels.shape or not np.isfinite(weights).all() or
            np.any(weights <= 0) or not np.isfinite(x).all() or np.any(labels < 0) or np.any(labels >= 8)):
        raise ValueError("Invalid head inputs")
    targets = np.eye(8)[labels]
    penalties = (0.12, 0.4, 1.0)
    offsets = (0.55, 1.0)
    costs = np.zeros((7, len(penalties), len(offsets)))
    for part in range(4):
        ins, out = split != part, split == part
        normalized = unit(x - x[ins].mean(axis=0))
        kernel = normalized[ins] @ normalized[ins].T
        query = normalized[out] @ normalized[ins].T
        for k in range(7):
            actual = targets[out, k]
            for j, penalty in enumerate(penalties):
                a, prior = coefficients(kernel, targets[ins, k], weights[ins, k], penalty)
                for h, offset in enumerate(offsets):
                    result = query @ a + prior * offset
                    # Use training-group prediction error and class-balanced recall.
                    misses = (result.argmax(1) != actual.argmax(1))
                    cost = np.square(result - actual).sum(1) + misses * 0.5
                    costs[k, j, h] += np.average(cost, weights=weights[out, k])
    center = x.mean(axis=0)
    normalized = unit(x - center)
    kernel = normalized @ normalized.T
    heads, biases, selected = [], [], []
    lookup = {r["image"]: i for i, r in enumerate(rows)}
    tasks = [[] for _ in range(7)]
    for image, k in recall:
        if image not in lookup or type(k) is not int or k not in range(7) or lookup[image] in tasks[k]:
            raise ValueError("Invalid training recall")
        i = lookup[image]
        if any(title(r["product"], version) == title(rows[i]["product"], version) and r["y"][k] != rows[i]["y"][k] for r in rows):
            raise ValueError("Contradictory training recall")
        tasks[k].append(i)
    for k, grid in enumerate(costs):
        j, h = np.unravel_index(grid.argmin(), grid.shape)
        a, prior = coefficients(kernel, targets[:, k], weights[:, k], penalties[j])
        biases.append(prior * offsets[h])
        heads.append(constrain(normalized.T @ a, biases[-1], normalized, kernel, labels[:, k], tasks[k]))
        selected.append(dict(penalty=penalties[j], offset=offsets[h]))
    params = dict(center=center, weights=np.concatenate(heads, axis=1), bias=np.stack(biases))
    if not all(np.isfinite(t).all() for t in params.values()) or not np.linalg.norm(params["weights"]):
        raise ValueError("Invalid readout")
    return {k: v.astype(np.float32) for k, v in params.items()}, selected


def product_tokens(mx, encode, product, version=VERSION):
    prefix = encode("电商商品名称：")
    name = encode(title(product, version))
    if not name:
        raise ValueError("Missing product")
    suffix = encode("。这件商品的特点和使用场景是")
    return mx.array([prefix + name + suffix]), mx.array(list(range(len(prefix), len(prefix) + len(name))))


def representation(mx, model, tokens, positions):
    hidden = model.model(tokens)[0].astype(mx.float32)
    def norm(x):
        return x / mx.maximum(mx.sqrt(mx.sum(x * x)), 1e-7)
    pooled = mx.mean(mx.take(hidden, positions, axis=0), axis=0)
    return mx.concatenate([norm(pooled), norm(hidden[-1])])


def logits(mx, params, feature):
    delta = feature - params["center"]
    latent = delta / mx.maximum(mx.sqrt(mx.sum(delta * delta)), 1e-7)
    return 4.0 * ((latent @ params["weights"]).reshape(7, 8) + params["bias"])
