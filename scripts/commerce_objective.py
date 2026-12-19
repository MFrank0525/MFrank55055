"""Prepare a title-conditioned objective using training examples only."""
from collections import Counter


def prompt_ids(product, headings, questions, encode):
    # Put the product after the option bank so later slots still see the same item nearby.
    text = "给定商品和候选项，预测店铺主图的设计。每项选一个字母。\n" + "\n".join(questions)
    ids = encode(text + "\n商品名称：" + product[:72] + "\n该商品主图")
    ends = []
    for heading in headings:
        ids.extend(encode("\n" + heading + "："))
        ends.append(len(ids) - 1)
    return ids, ends


def balance(rows):
    groups = Counter(row["group"] for row in rows)
    labels = [Counter(items) for items in zip(*(row["y"] for row in rows))]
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
        for value, counts in zip(row["y"], labels):
            factor = (max(counts.values()) / counts[value]) ** 0.25
            factors.append(strength * min(factor, 1.5))
        result.append(factors)
    return result


def diagnostics(rows, outputs):
    if len(rows) != len(outputs) or not rows:
        raise ValueError("Incomplete train diagnostics")
    counts = list(map(Counter, zip(*outputs)))
    labels = [Counter(items) for items in zip(*(row["y"] for row in rows))]
    return dict(count=len(rows), flat=[len(p) == 1 and len(t) > 1 for p, t in zip(counts, labels)],
                distinct=[len(p) for p in counts])
