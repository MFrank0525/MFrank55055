import type { FeishuProductRecord } from "../feishu/types.js";
import { evaluateControlledSpecTemplatePriceCardinality, parseFeishuProductPrices } from "../business/publish-from-spu/price-inventory-rules.js";
import { getProductCategoryPlan, resolveMainImageShopAssignments } from "./product-category.js";
import { buildTitlesFromFeishuKeywords } from "./title-sheets.js";

export function planListingTargets(record: FeishuProductRecord) {
  const category = getProductCategoryPlan(record.productCategory);
  const prices = parseFeishuProductPrices(record.productPriceText);
  const cardinality = evaluateControlledSpecTemplatePriceCardinality({
    specTemplate: record.specTemplate,
    priceCount: prices.length
  });
  if (!cardinality.passed) throw new Error(cardinality.issue);
  const titles = buildTitlesFromFeishuKeywords({
    keywordText: record.titleKeywordText,
    fixedSuffixText: record.titleSuffixText,
    productCategory: category.category,
    titleCount: category.titleCount
  });
  return resolveMainImageShopAssignments({
    shopCodes: category.shopCodes,
    imagesPerShop: category.imagesPerShop,
    totalImageCount: category.titleCount
  }).map((assignment, index) => ({ ...assignment, slot: index + 1, title: titles[index] }));
}
