"""CPU-only checks for grouping, input discipline, and sensitivity to product features."""
import numpy as np
from commerce_readout import fit, unit, title, folds, product_tokens

assert title("  Ａ商品  ") == "A商品"
common = "商品" * 40
left, right = common + "规格120mL*3支", common + "规格150mL*5支"
for version in ("product-readout-v1", "product-readout-v2"):
    assert title(left, version) == title(right, version) == common[:16]
assert title(left) == left and title(right) == right
assert title("🧴" * 150 + "规格150mL*5支").endswith("规格150mL*5支")
assert len(title("🧴" * 150 + "规格150mL*5支")) == 120
for version in ("product-readout-v1", "product-readout-v2", "product-readout-v3"):
    tokens, positions = product_tokens(np, list, left, version)
    assert "".join(tokens[0, positions]) == title(left, version)
try:
    title(left, "unsupported")
    raise AssertionError("Unknown readout accepted")
except ValueError:
    pass
rows = [dict(group=str(i//4), image=str(i), product="商品" + str(i), y=[(i + k) % 2 for k in range(7)]) for i in range(48)]
features = np.array([[1, -1, 0] if i % 2 else [-1, 1, 0] for i in range(48)])
parts = folds(rows)
assert len(set(parts)) == 4 and all(len(set(parts[i:i+4])) == 1 for i in range(0, 48, 4))
params, tuning = fit(rows, features, np.ones((48, 7)))
assert set(params) == {"weights", "bias", "center"} and len(tuning) == 7
out = unit(features - params["center"]) @ params["weights"]
predicted = (out.reshape(-1, 7, 8) + params["bias"]).argmax(-1)
assert predicted.tolist() == [r["y"] for r in rows]
assert not np.any(predicted == predicted[::-1])
for x in (features[:10], np.ones_like(features) * np.nan, np.ones_like(features)):
    try:
        fit(rows, x, np.ones((48, 7)))
        raise AssertionError("Invalid training features accepted")
    except ValueError:
        pass
# A verified minority example can be learned without overwriting all other products.
minority = [dict(r, y=[0] * 7) for r in rows]
minority[-1]["y"][0] = 1
unique = np.eye(len(rows))
focus = [("47", 0)]
fixed, _ = fit(minority, unique, np.ones((48, 7)), focus)
z = unit(unique - fixed["center"]) @ fixed["weights"]
assert (z.reshape(-1, 7, 8) + fixed["bias"]).argmax(-1).tolist() == [r["y"] for r in minority]
for bad in ([("unseen", 0)], focus * 2, [("47", 7)]):
    try:
        fit(minority, unique, np.ones((48, 7)), bad)
        raise AssertionError("Invalid correction accepted")
    except ValueError:
        pass
# A constant class offset must cost something even when the contrast cancels.
from commerce_objective import anchor_loss
base = np.array([[0.2, 1.1, -1e6], [2.0, 0.3, -0.1]])
assert np.allclose(anchor_loss(np, base, base), [0, 0])
assert np.allclose(anchor_loss(np, base + 0.5, base), [0, 0])
shifted = base.copy()
shifted[:, 0] += 0.5
assert np.all(anchor_loss(np, shifted, base) > 0)
assert np.allclose(anchor_loss(np, shifted, base), [0.125, 1 / 6])
masked = base.copy()
masked[0, 2] = -900000
assert np.allclose(anchor_loss(np, masked, base), [0, 0])
print("Grouped readout training, distinct product decisions and invalid inputs passed")
