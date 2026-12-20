"""Prepare a title-conditioned objective using training examples only."""
from collections import Counter


def prompt_ids(product, headings, questions, encode, repeat=False, *, full=False):
    # Put the product after the option bank so later slots still see the same item nearby.
    text = "给定商品和候选项，预测店铺主图的设计。每项选一个字母。\n" + "\n".join(questions)
    name = product if full else product[:72]
    ids = encode(text + "\n商品名称：" + name + "\n该商品主图")
    ends = []
    for heading in headings:
        short = "「" + product[:16] + "」" if repeat else ""
        ids.extend(encode("\n" + short + heading + "："))
        ends.append(len(ids) - 1)
    return ids, ends


def product_pairs(rows):
    """Match different product groups using training labels only, consuming each row once."""
    pool = list(range(len(rows)))
    while pool:
        i = pool.pop()
        if not pool:
            yield i, None
            return
        def score(j):
            distinct = rows[i]["group"] != rows[j]["group"] and rows[i]["product"] != rows[j]["product"]
            return distinct, sum(a != b for a, b in zip(rows[i]["y"], rows[j]["y"]))
        j = max(pool, key=score)
        pool.remove(j)
        yield i, j


def contrast_mask(left, right):
    distinct = left["product"] != right["product"] and left["group"] != right["group"]
    return [int(distinct and a != b) for a, b in zip(left["y"], right["y"])]


def anchor_loss(mx, current, initial):
    """Keep the original differences between valid classes, ignoring a common offset."""
    active = initial > -100000
    delta = mx.where(active, current - initial, 0.0)
    mean = mx.sum(delta, axis=-1, keepdims=True) / mx.maximum(mx.sum(active, axis=-1, keepdims=True), 1)
    centered = mx.where(active, delta - mean, 0.0)
    return mx.sum(centered * centered, axis=-1)


def ranking_loss(mx, a, b, left, right, mask):
    # Compare correct and swapped assignments. A shared class bias cancels exactly.
    diff = a - b
    own = mx.take_along_axis(diff, left[:, None], axis=-1).squeeze(-1)
    other = mx.take_along_axis(diff, right[:, None], axis=-1).squeeze(-1)
    return mx.logaddexp(0.0, other - own) * mask


def balance(rows, class_focus=None):
    groups = Counter(row["group"] for row in rows)
    labels = [Counter(items) for items in zip(*(row["y"] for row in rows))]
    if class_focus is not None and (not isinstance(class_focus, list) or len(class_focus) != len(labels) or
            any(not isinstance(row, list) or len(row) <= max(counts) or len(row) > 8 or
                any(type(v) not in (float, int) or not 1 <= v <= 1.5 for v in row)
                for row, counts in zip(class_focus, labels))):
        raise ValueError("Invalid class weights")
    result = []
    for row in rows:
        strength = float(row["weight"])
        if not 1 <= strength <= 2:
            raise ValueError("Invalid channel weight")
        # Reduce the influence of repeated high-volume groups, retaining recent sales.
        if strength == 1:
            quota = max(8, len(rows) * 0.08)
            strength = max(0.45, min(1.0, (quota / groups[row["group"]]) ** 0.4))
        factors = []
        revisit = row.get("revisit", [])
        verified = row.get("teacherFocus", [])
        for subset in [revisit, verified]:
            if len(set(subset)) != len(subset) or any(type(k) is not int or k < 0 or k >= len(labels) for k in subset):
                raise ValueError("Invalid training focus")
        for i, (value, counts) in enumerate(zip(row["y"], labels)):
            factor = (max(counts.values()) / counts[value]) ** 0.25
            # The same error cannot stack two bonuses. No teacher-supplied labels.
            bonus = 1.5 if i in verified else 1.3 if i in revisit else 1.0
            if class_focus is not None:
                bonus = max(bonus, class_focus[i][value])
            factors.append(min(3.0, strength * min(factor, 1.5) * bonus))
        result.append(factors)
    return result


def panel(rows, limit):
    # Keep a random half for calibration. The input has been shuffled deterministically.
    marked = [r for r in rows if r.get("teacherFocus")]
    if len(marked) > limit:
        raise ValueError("Cannot omit a correction")
    sold = sorted((r for r in rows if r["weight"] > 1 and not r.get("teacherFocus")),
                  key=lambda r: -r["weight"])[:max(0, limit // 2 - len(marked))]
    selected = marked + sold
    chosen = {r["image"] for r in selected}
    return (selected + [r for r in rows if r["image"] not in chosen])[:limit]


def diagnostics(rows, outputs):
    if len(rows) != len(outputs) or not rows:
        raise ValueError("Incomplete train diagnostics")
    counts = list(map(Counter, zip(*outputs)))
    labels = [Counter(items) for items in zip(*(row["y"] for row in rows))]
    return dict(count=len(rows), flat=[len(p) == 1 and len(t) > 1 for p, t in zip(counts, labels)],
                distinct=[len(p) for p in counts])
