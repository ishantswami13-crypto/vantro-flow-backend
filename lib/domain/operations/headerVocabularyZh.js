// FILE: lib/domain/operations/headerVocabularyZh.js
// Chinese column headers for the operational importer and semantic discovery.
//
// Taiwanese manufacturers export from Digiwin (鼎新 Workflow / TIPTOP / T100)
// and similar ERPs; mainland suppliers from Kingdee (金蝶) and Yonyou (用友).
// Those exports use a small, stable vocabulary. Both scripts are listed:
// Traditional (Taiwan, Hong Kong) and Simplified (mainland). Each term is the
// ERP's own printed column name, not a translation of an English header.
//
// Merged into operationalImport.FIELDS, so the CSV importer, the readiness
// check and Deep Core discovery all read them. Terms that mean different
// things on a sales and a purchase file (預交日, 單價) are listed under both:
// the file's role decides which field they are.

const T = (...xs) => xs;

const ZH = {
  common: {
    sku: T('品號', '料號', '料件編號', '料件编号', '品项编号', '物料編號', '物料编号', '物料編碼', '物料编码', '存貨編碼', '存货编码', '產品編號', '产品编号', '零件號碼'),
    product_name: T('品名', '料件名稱', '料件名称', '物料名稱', '物料名称', '存貨名稱', '存货名称', '產品名稱', '产品名称', '品名規格'),
    line_ref: T('序號', '序号', '項次', '项次', '行號', '行号'),
    currency: T('幣別', '币别', '幣種', '币种', '交易幣別', '交易币别'),
  },
  orders: {
    customer_name: T('客戶', '客户', '客戶名稱', '客户名称', '客戶簡稱', '客户简称', '訂貨客戶', '订货客户'),
    customer_ref: T('客戶代號', '客户代号', '客戶編號', '客户编号', '客戶編碼', '客户编码'),
    order_ref: T('訂單單號', '订单单号', '訂單號碼', '订单号码', '訂單編號', '订单编号', '銷售訂單號', '销售订单号', '受訂單號'),
    quantity: T('訂單數量', '订单数量', '訂購數量', '订购数量', '銷售數量', '销售数量', '受訂數量'),
    outstanding_quantity: T('未交數量', '未交数量', '未出貨數量', '未出货数量', '未發貨數量', '未发货数量', '待出貨數量'),
    unit_price: T('單價', '单价', '銷售單價', '销售单价', '含稅單價', '含税单价'),
    order_date: T('訂單日期', '订单日期', '單據日期', '单据日期', '接單日'),
    promised_date: T('預交日', '預交日期', '预交日期', '交貨日期', '交货日期', '約定交貨日', '约定交货日', '客戶需求日', '出貨日期'),
    status: T('狀態', '状态', '結案碼', '结案码', '訂單狀態'),
  },
  purchase_lines: {
    supplier_name: T('廠商', '厂商', '廠商名稱', '厂商名称', '廠商簡稱', '厂商简称', '供應商', '供应商', '供應商名稱', '供应商名称'),
    supplier_ref: T('廠商代號', '厂商代号', '廠商編號', '供應商編號', '供应商编号', '供應商編碼', '供应商编码'),
    supplier_tax_id: T('統一編號', '统一编号', '統編'),
    po_ref: T('採購單號', '采购单号', '採購單編號', '采购订单号', '採購訂單號', '采购订单编号'),
    quantity: T('採購數量', '采购数量', '訂購數量', '订购数量'),
    received_quantity: T('已交數量', '已交数量', '已收數量', '已收数量', '已入庫數量', '已入库数量', '進貨數量', '验收数量', '驗收數量'),
    outstanding_quantity: T('未交數量', '未交数量', '未入庫數量', '未入库数量'),
    expected_date: T('預交日', '預交日期', '预交日期', '預計到廠日', '预计到厂日', '交貨日期', '交货日期', '到貨日期', '到货日期', '預計交期'),
    purchase_date: T('採購日期', '采购日期', '單據日期', '单据日期'),
    unit_cost: T('採購單價', '采购单价', '單價', '单价', '進價', '进价'),
    status: T('狀態', '状态', '結案碼', '结案码'),
  },
  products: {
    on_hand: T('庫存數量', '库存数量', '庫存量', '库存量', '現有庫存', '现有库存', '結存數量', '结存数量', '在庫數量'),
    unit: T('單位', '单位', '庫存單位', '库存单位', '計量單位', '计量单位'),
    unit_price: T('標準售價', '标准售价', '售價', '售价', '銷售單價', '销售单价'),
    category: T('品號類別', '分類', '分类', '物料類別', '物料类别', '存貨分類', '存货分类'),
  },
  components: {
    finished_sku: T('主件品號', '主件料號', '主件料号', '主件編號', '父項物料', '父项物料', '父件編碼', '父件编码', '成品品號'),
    finished_name: T('主件品名', '父項名稱', '父项名称', '成品品名'),
    component_sku: T('元件品號', '元件料號', '元件料号', '子件品號', '子項物料', '子项物料', '子件編碼', '子件编码'),
    component_name: T('元件品名', '子項名稱', '子项名称', '子件品名'),
    quantity_per_unit: T('組成用量', '组成用量', '單位用量', '单位用量', '用量'),
  },
};

// Status words in Chinese exports. 結案 = closed, 作廢 = void.
const ORDER_STATUS_ZH = {
  new: ['未結案', '未结案', '未出貨', '未出货'],
  confirmed: ['已確認', '已确认', '部分出貨', '部分出货', '生產中', '生产中'],
  dispatched: ['已出貨', '已出货'],
  delivered: ['已結案', '已结案', '結案', '结案', '已完成'],
  cancelled: ['作廢', '作废', '取消', '已取消'],
};
const PO_STATUS_ZH = {
  open: ['未結案', '未结案', '未交', '部分交貨', '部分交货', '進行中', '进行中'],
  closed: ['已結案', '已结案', '結案', '结案', '已交齊', '已交齐'],
  cancelled: ['作廢', '作废', '取消', '已取消'],
};

/** Adds the Chinese aliases to an importer FIELDS table in place. */
function mergeInto(FIELDS) {
  for (const [kind, defs] of Object.entries(FIELDS)) {
    for (const [field, def] of Object.entries(defs)) {
      const extra = [...((ZH[kind] || {})[field] || []), ...(kind !== 'components' && kind !== 'products' ? (ZH.common[field] || []) : []), ...(kind === 'products' && (field === 'sku' || field === 'product_name') ? ZH.common[field] : [])];
      if (!extra.length) continue;
      // COMMON definitions are shared objects; give each field its own list.
      defs[field] = { ...def, aliases: [...new Set([...def.aliases, ...extra])] };
    }
  }
  return FIELDS;
}

/** True when a string contains CJK ideographs (headers are matched by containment then). */
const HAN = /\p{Script=Han}/u;
function isHan(s) { return HAN.test(String(s || '')); }

module.exports = { ZH, ORDER_STATUS_ZH, PO_STATUS_ZH, mergeInto, isHan };
