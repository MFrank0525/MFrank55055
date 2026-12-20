"""No GPU, network, seller records or credentials are used in this test."""
from commerce_objective import prompt_ids, balance, diagnostics, product_pairs, contrast_mask, panel

encode = lambda text: list(text)
product = "日常外出产品"
headings = ["风格", "场景"]
questions = ["风格 A实景 B棚拍", "场景 A居家 B通勤"]
tokens, ends = prompt_ids(product, headings, questions, encode)
assert "".join(tokens).count(product) == 1
long_product = product + "乙" * 75 + "规格120mL*3支"
full_tokens, _ = prompt_ids(long_product, headings, questions, encode, repeat=True, full=True)
assert long_product in "".join(full_tokens)
assert long_product not in "".join(prompt_ids(long_product, headings, questions, encode, repeat=True)[0])
assert all(tokens[i] == "：" for i in ends)
assert tokens.index("日") > tokens.index("通") and tokens.index("日") < ends[0] < ends[1]
rows = [dict(group="1", y=[0, 1], weight=1) for _ in range(180)]
rows += [dict(group="1", y=[0, 1], weight=1.8), dict(group="2", y=[1, 1], weight=1)]
weights = balance(rows)
assert weights[0][0] < weights[-1][0]
assert weights[0][1] < weights[-1][1]
assert weights[-2][0] > weights[0][0]
assert all(0 < x <= 3 for row in weights for x in row)
assert diagnostics(rows, [[0, 1] for _ in rows])["flat"] == [True, False]
repeated, slots = prompt_ids(product, headings, questions, encode, True)
assert "".join(repeated).count(product) == 3
assert all(repeated[i] == "：" for i in slots)
batch = [dict(group=str(i // 3), product="品" + str(i), y=[i % 2, 1]) for i in range(11)]
pairs = list(product_pairs(batch))
assert sorted(i for pair in pairs for i in pair if i is not None) == list(range(11))
assert len(pairs) == 6 and pairs[-1][1] is None
assert contrast_mask(batch[0], batch[1]) == [0, 0]
assert contrast_mask(batch[0], batch[3]) == [1, 0]
assert contrast_mask(batch[0], {**batch[3], "product": batch[0]["product"]}) == [0, 0]
focus = [dict(group="a", y=[0, 1], weight=1, revisit=[0]), dict(group="b", y=[0, 1], weight=1)]
assert balance(focus) == [[1.3, 1.0], [1.0, 1.0]]
combined = [{**focus[0], "teacherFocus": [0, 1]}, focus[1]]
assert balance(combined) == [[1.5, 1.5], [1.0, 1.0]]
class_weights = [[1.4], [1.0, 1.1]]
assert balance(combined, class_weights) == [[1.5, 1.5], [1.4, 1.1]]
assert balance(focus, class_weights) == [[1.4, 1.1], [1.4, 1.1]]
for wrong in ([], [[1], []], [[1.51], [1, 1]], [[True], [1, 1]], [[1], [1, float("nan")]]):
    try:
        balance(focus, wrong)
        raise AssertionError("Invalid class weights accepted")
    except ValueError:
        pass
for invalid in ([-1], [0, 0], [True], [2]):
    try:
        balance([{**focus[0], "teacherFocus": invalid}])
        raise AssertionError("Invalid teacher decision")
    except ValueError:
        pass
    try:
        balance([{**focus[0], "revisit": invalid}])
        raise AssertionError("Bad focus accepted")
    except ValueError:
        pass
panel_rows = [dict(image=str(i), weight=1.0) for i in range(170)]
panel_rows[-1]["teacherFocus"] = [0]
panel_rows[-2]["weight"] = 1.8
observed = panel(panel_rows, 64)
assert len(observed) == len(set(x["image"] for x in observed)) == 64
assert observed[0]["image"] == "169" and observed[1]["image"] == "168"
print("Product conditioning, train-only class balancing and collapse detection passed")
