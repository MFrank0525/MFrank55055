"""No GPU, network, seller records or credentials are used in this test."""
from commerce_objective import prompt_ids, balance, diagnostics, product_pairs, contrast_mask

encode = lambda text: list(text)
product = "日常外出产品"
headings = ["风格", "场景"]
questions = ["风格 A实景 B棚拍", "场景 A居家 B通勤"]
tokens, ends = prompt_ids(product, headings, questions, encode)
assert "".join(tokens).count(product) == 1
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
print("Product conditioning, train-only class balancing and collapse detection passed")
