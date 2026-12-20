"""CPU-only checks for grouping, input discipline, and sensitivity to product features."""
import numpy as np
from commerce_readout import fit, unit, title, folds

assert title("  Ａ商品  ") == "A商品"
assert len(title("商品" * 20)) == 16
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
print("Grouped readout training, distinct product decisions and invalid inputs passed")
