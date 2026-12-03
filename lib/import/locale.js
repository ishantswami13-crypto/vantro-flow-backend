'use strict';
// lib/import/locale.js — reading receivables exports written in other
// languages and number conventions, without guessing.
//
//   localizedField(header)      "Fälligkeitsdatum" -> { field: 'due_date', language: 'de' }
//   detectDecimalComma(values)  does this money column write 1.234,56?
//   parseLocaleAmount(raw, opt) amount under a stated convention, or null
//   parseLocalizedDate(raw)     "12. März 2026", "12 de marzo de 2026", "2026年3月12日" -> ISO
//
// Field names are the canonical ones used by lib/import/receivablesMapper.js:
// customer_name, invoice_number, invoice_date, due_date, amount, balance,
// paid, payment_date, status, currency, terms_days, phone, email.
//
// Rules:
//   - A localized header is an exact label from the list below (after
//     Unicode NFKC, case folding, and an accent-free / German ae-oe-ue
//     spelling). Nothing is translated on the fly and nothing is fuzzy.
//   - Labels that are usually a yes/no column ("bezahlt", "payé", "pagado")
//     are not money labels; only "amount paid" phrasings are.
//   - A column uses decimal commas only when some value proves it (",dd" at
//     the end) and no value proves the opposite (".dd" at the end). Without
//     proof, "10.000" stays unread rather than becoming ten or ten thousand.

const LOCALIZED = {
  customer_name: {
    de: ['kunde', 'kundenname', 'name des kunden', 'debitor', 'debitorname', 'geschäftspartner'],
    fr: ['client', 'nom du client', 'nom client', 'raison sociale'],
    es: ['cliente', 'nombre del cliente', 'nombre cliente', 'razón social'],
    pt: ['cliente', 'nome do cliente', 'razão social'],
    it: ['cliente', 'nome cliente', 'ragione sociale'],
    nl: ['klant', 'klantnaam', 'debiteur', 'debiteurnaam'],
    hi: ['ग्राहक', 'ग्राहक का नाम', 'पार्टी', 'पार्टी का नाम'],
    ja: ['顧客', '顧客名', '得意先', '得意先名', '取引先', '取引先名'],
    zh: ['客户', '客户名称', '客户名'],
    ar: ['العميل', 'اسم العميل'],
  },
  invoice_number: {
    de: ['rechnungsnummer', 'rechnungsnr', 'rechnungsnr.', 'rechnung nr', 'rechnung nr.', 'belegnummer', 'belegnr', 'belegnr.'],
    fr: ['numéro de facture', 'n° facture', 'n° de facture', 'facture n°', 'no facture', 'numéro facture'],
    es: ['número de factura', 'nº factura', 'nº de factura', 'no. factura', 'número factura'],
    pt: ['número da fatura', 'nº fatura', 'nº da fatura', 'número da nota'],
    it: ['numero fattura', 'n. fattura', 'nr. fattura', 'numero documento'],
    nl: ['factuurnummer', 'factuurnr', 'factuurnr.'],
    hi: ['बिल नंबर', 'बिल संख्या', 'चालान संख्या', 'चालान नंबर'],
    ja: ['請求書番号', '請求番号', '伝票番号'],
    zh: ['发票号', '发票号码', '单据号', '单号'],
    ar: ['رقم الفاتورة'],
  },
  invoice_date: {
    de: ['rechnungsdatum', 'belegdatum', 'datum'],
    fr: ['date de facture', 'date facture', 'date de facturation', 'date'],
    es: ['fecha de factura', 'fecha factura', 'fecha de emisión', 'fecha'],
    pt: ['data da fatura', 'data de emissão', 'data'],
    it: ['data fattura', 'data documento', 'data'],
    nl: ['factuurdatum', 'datum'],
    hi: ['बिल की तारीख', 'बिल तिथि', 'तारीख', 'दिनांक'],
    ja: ['請求日', '発行日', '日付', '請求書日付'],
    zh: ['开票日期', '发票日期', '日期'],
    ar: ['تاريخ الفاتورة', 'التاريخ'],
  },
  due_date: {
    de: ['fälligkeitsdatum', 'fällig am', 'fälligkeit', 'fällig'],
    fr: ["date d'échéance", 'échéance', 'date échéance'],
    es: ['fecha de vencimiento', 'vencimiento', 'fecha vencimiento'],
    pt: ['data de vencimento', 'vencimento'],
    it: ['data scadenza', 'scadenza', 'data di scadenza'],
    nl: ['vervaldatum', 'vervaldag'],
    hi: ['देय तिथि', 'नियत तारीख', 'देय तारीख'],
    ja: ['支払期日', '期日', '支払期限', '入金予定日'],
    zh: ['到期日', '付款到期日', '到期日期'],
    ar: ['تاريخ الاستحقاق'],
  },
  amount: {
    de: ['betrag', 'rechnungsbetrag', 'bruttobetrag', 'brutto', 'gesamtbetrag', 'summe'],
    fr: ['montant', 'montant ttc', 'montant de la facture', 'total ttc', 'montant total'],
    es: ['importe', 'importe total', 'monto', 'total factura', 'monto total'],
    pt: ['valor', 'valor total', 'valor da fatura'],
    it: ['importo', 'importo totale', 'totale fattura', 'totale documento'],
    nl: ['bedrag', 'factuurbedrag', 'totaalbedrag'],
    hi: ['राशि', 'कुल राशि', 'बिल राशि'],
    ja: ['請求金額', '金額', '合計金額'],
    zh: ['金额', '发票金额', '总金额', '价税合计'],
    ar: ['المبلغ', 'قيمة الفاتورة', 'الإجمالي'],
  },
  balance: {
    de: ['offener betrag', 'restbetrag', 'saldo', 'offener posten', 'offene posten'],
    fr: ['solde', 'reste à payer', 'montant dû', 'restant dû'],
    es: ['saldo', 'saldo pendiente', 'importe pendiente'],
    pt: ['saldo', 'saldo devedor', 'valor em aberto'],
    it: ['saldo', 'residuo', 'importo residuo'],
    nl: ['openstaand bedrag', 'openstaand', 'saldo'],
    hi: ['बकाया', 'बकाया राशि', 'शेष राशि'],
    ja: ['残高', '未収金額', '未入金額', '請求残高'],
    zh: ['余额', '未收金额', '应收余额'],
    ar: ['الرصيد', 'المبلغ المستحق', 'المتبقي'],
  },
  paid: {
    de: ['bezahlter betrag', 'gezahlter betrag', 'zahlungseingang'],
    fr: ['montant payé', 'montant réglé', 'montant encaissé'],
    es: ['importe pagado', 'importe cobrado', 'monto pagado'],
    pt: ['valor pago', 'valor recebido'],
    it: ['importo pagato', 'importo incassato'],
    nl: ['betaald bedrag'],
    hi: ['प्राप्त राशि', 'भुगतान राशि'],
    ja: ['入金額', '入金済額'],
    zh: ['已收金额', '收款金额'],
    ar: ['المبلغ المدفوع'],
  },
  payment_date: {
    de: ['zahlungsdatum', 'bezahlt am'],
    fr: ['date de paiement', 'date de règlement'],
    es: ['fecha de pago', 'fecha de cobro'],
    pt: ['data de pagamento', 'data do pagamento'],
    it: ['data pagamento', 'data incasso'],
    nl: ['betaaldatum'],
    hi: ['भुगतान तिथि', 'भुगतान की तारीख'],
    ja: ['入金日'],
    zh: ['收款日期', '付款日期'],
    ar: ['تاريخ الدفع'],
  },
  status: {
    de: ['zahlungsstatus', 'status'],
    fr: ['statut', 'état', 'statut de paiement'],
    es: ['estado', 'estado de pago'],
    pt: ['situação', 'status'],
    it: ['stato', 'stato pagamento'],
    nl: ['status', 'betaalstatus'],
    hi: ['स्थिति'],
    ja: ['ステータス', '状態', '入金状況'],
    zh: ['状态', '付款状态'],
    ar: ['الحالة'],
  },
  currency: {
    de: ['währung'], fr: ['devise', 'monnaie'], es: ['moneda', 'divisa'], pt: ['moeda'], it: ['valuta'], nl: ['valuta', 'munteenheid'],
    hi: ['मुद्रा'], ja: ['通貨'], zh: ['币种', '货币'], ar: ['العملة'],
  },
  terms_days: {
    de: ['zahlungsziel', 'zahlungsziel tage', 'zahlungsziel (tage)'],
    fr: ['délai de paiement', 'délai de paiement (jours)'],
    es: ['plazo de pago', 'días de crédito'],
    pt: ['prazo de pagamento', 'prazo (dias)'],
    it: ['termini di pagamento', 'giorni di pagamento'],
    nl: ['betalingstermijn', 'betaaltermijn'],
    hi: ['उधार दिन', 'क्रेडिट दिन'],
    ja: ['支払サイト', '支払条件'],
    zh: ['账期', '信用天数', '账期天数'],
    ar: ['مدة الائتمان'],
  },
  phone: {
    de: ['telefon', 'telefonnummer', 'handy', 'mobilnummer'], fr: ['téléphone', 'portable', 'numéro de téléphone'],
    es: ['teléfono', 'móvil', 'celular'], pt: ['telefone', 'celular'], it: ['telefono', 'cellulare'], nl: ['telefoon', 'telefoonnummer', 'mobiel'],
    hi: ['फ़ोन', 'फोन', 'मोबाइल', 'फोन नंबर', 'मोबाइल नंबर'], ja: ['電話番号', '電話', '携帯番号'], zh: ['电话', '手机', '联系电话'], ar: ['الهاتف', 'رقم الهاتف', 'الجوال'],
  },
  email: {
    de: ['e-mail-adresse'], fr: ['courriel', 'adresse e-mail', 'adresse électronique'], es: ['correo', 'correo electrónico'],
    pt: ['correio eletrônico'], it: ['posta elettronica'], nl: ['e-mailadres'], hi: ['ईमेल'], ja: ['メールアドレス', 'メール'], zh: ['邮箱', '电子邮件'], ar: ['البريد الإلكتروني'],
  },
};

const LANGUAGE_NAMES = { de: 'German', fr: 'French', es: 'Spanish', pt: 'Portuguese', it: 'Italian', nl: 'Dutch', hi: 'Hindi', ja: 'Japanese', zh: 'Chinese', ar: 'Arabic' };

/** The spellings one header is compared under: NFKC lower case, accent-free, German ae/oe/ue/ss. */
function headerKeys(h) {
  const base = String(h ?? '').replace(/^﻿/, '').normalize('NFKC').toLowerCase()
    .replace(/[_\s  ]+/g, ' ').replace(/\s*[:：]\s*$/, '').trim();
  // Only the Latin combining-accent block is removed: Devanagari vowel signs
  // and Arabic marks are part of the word.
  const plain = base.normalize('NFD').replace(/[̀-ͯ]/g, '').normalize('NFC');
  const german = base.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  return [...new Set([base, plain, german])];
}

const INDEX = new Map();
for (const [field, byLang] of Object.entries(LOCALIZED)) {
  for (const [language, labels] of Object.entries(byLang)) {
    for (const label of labels) {
      for (const k of headerKeys(label)) {
        if (!INDEX.has(k)) INDEX.set(k, []);
        const list = INDEX.get(k);
        if (!list.some((x) => x.field === field)) list.push({ field, language });
      }
    }
  }
}

/** Every field a localized label names (usually one). */
function localizedFields(header) {
  for (const k of headerKeys(header)) if (INDEX.has(k)) return INDEX.get(k);
  return [];
}
/** { field, language } when the header is a known localized label for `field`. */
function localizedMatch(header, field) {
  return localizedFields(header).find((x) => x.field === field) || null;
}

// ── Numbers ───────────────────────────────────────────────────────────────

const SPACES = /[\s  ']/g; // 1 234,56 · 1 234,56 (narrow no-break space) · 1'234.56 (Swiss)
const SYMBOLS = /₹|rs\.?|inr|€|eur|\$|usd|£|gbp|¥|jpy|cny|rmb|chf|fr\.|kwd|aed|sar/gi;
const core = (v) => String(v ?? '').replace(SYMBOLS, '').replace(/\b(dr|cr)\.?$/i, '').replace(/[()\-+]/g, '').replace(SPACES, '').trim();

/**
 * Decimal commas in a money column: true only when some value ends in ",d" or
 * ",dd" and none ends in ".d" or ".dd". Indian "1,23,456" and western
 * "1,234" end in three digits and prove nothing either way.
 */
function detectDecimalComma(values) {
  let comma = 0; let dot = 0;
  for (const v of values) {
    if (typeof v === 'number') { if (!Number.isInteger(v)) dot++; continue; }
    const s = core(v);
    if (/,\d{1,2}$/.test(s)) comma++;
    if (/\.\d{1,2}$/.test(s)) dot++;
  }
  return comma > 0 && dot === 0;
}

/**
 * An amount under a stated convention. decimalComma: "1.234,56" -> 1234.56.
 * decimals: 2, or 3 for currencies with three minor digits. Returns a number or
 * null when the text is not an amount under that convention.
 */
function parseLocaleAmount(raw, { decimalComma = false, decimals = 2 } = {}) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let s = String(raw).trim();
  if (!s) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1); }
  if (/\bcr\.?$/i.test(s)) sign = -1;
  s = s.replace(/\b(dr|cr)\.?$/i, '').replace(SYMBOLS, '').replace(SPACES, '');
  if (s.startsWith('-')) { sign = -sign; s = s.slice(1); }
  if (s.endsWith('-')) { sign = -sign; s = s.slice(0, -1); } // SAP-style trailing minus
  const dec = decimals === 3 ? '{1,3}' : '{1,2}';
  if (decimalComma) {
    if (!new RegExp(`^(\\d{1,3}(\\.\\d{3})+|\\d+)(,\\d${dec})?$`).test(s)) return null;
    return sign * Number(s.replace(/\./g, '').replace(',', '.'));
  }
  if (!new RegExp(`^(\\d{1,3}(,\\d{2,3})+|\\d+)(\\.\\d${dec})?$`).test(s)) return null;
  return sign * Number(s.replace(/,/g, ''));
}

// ── Dates with month names ───────────────────────────────────────────────

const MONTH_NAMES = {
  1: ['january', 'jan', 'januar', 'jänner', 'janvier', 'janv', 'enero', 'ene', 'janeiro', 'gennaio', 'gen', 'januari'],
  2: ['february', 'feb', 'februar', 'février', 'févr', 'fevrier', 'febrero', 'fevereiro', 'fev', 'febbraio', 'februari'],
  3: ['march', 'mar', 'märz', 'maerz', 'mars', 'marzo', 'março', 'marco', 'maart', 'mrt'],
  4: ['april', 'apr', 'avril', 'avr', 'abril', 'abr', 'aprile'],
  5: ['may', 'mai', 'mayo', 'maio', 'maggio', 'mag', 'mei'],
  6: ['june', 'jun', 'juni', 'juin', 'junio', 'junho', 'giugno', 'giu'],
  7: ['july', 'jul', 'juli', 'juillet', 'juil', 'julio', 'julho', 'luglio', 'lug'],
  8: ['august', 'aug', 'août', 'aout', 'agosto', 'ago'],
  9: ['september', 'sep', 'sept', 'septembre', 'septiembre', 'setembro', 'set', 'settembre'],
  10: ['october', 'oct', 'oktober', 'okt', 'octobre', 'octubre', 'outubro', 'out', 'ottobre', 'ott'],
  11: ['november', 'nov', 'novembre', 'noviembre', 'novembro'],
  12: ['december', 'dec', 'dezember', 'dez', 'décembre', 'decembre', 'diciembre', 'dic', 'dezembro', 'dicembre'],
};
const MONTH_INDEX = new Map();
for (const [m, names] of Object.entries(MONTH_NAMES)) for (const n of names) for (const k of headerKeys(n)) MONTH_INDEX.set(k, Number(m));

const isoOf = (y, m, d) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
};

/** "12. März 2026", "12 de marzo de 2026", "12-mars-26", "2026年3月12日", "2026年03月12日". ISO or null. */
function parseLocalizedDate(raw) {
  if (raw == null) return null;
  const s = String(raw).normalize('NFKC').trim();
  let m = s.match(/^(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?$/);
  if (m) return isoOf(+m[1], +m[2], +m[3]);
  m = s.toLowerCase().match(/^(\d{1,2})\.?(?:\s+de)?[\s\-/]+([\p{L}]+)\.?(?:\s+de)?[\s\-/,]+(\d{2,4})$/u);
  if (m) {
    const mon = MONTH_INDEX.get(m[2]) ?? headerKeys(m[2]).map((k) => MONTH_INDEX.get(k)).find(Boolean);
    if (!mon) return null;
    let y = +m[3]; if (y < 100) y += 2000;
    return isoOf(y, mon, +m[1]);
  }
  return null;
}

module.exports = { LOCALIZED, LANGUAGE_NAMES, headerKeys, localizedFields, localizedMatch, detectDecimalComma, parseLocaleAmount, parseLocalizedDate };
