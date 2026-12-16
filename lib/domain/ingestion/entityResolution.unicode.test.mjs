// F9: entity matching is Unicode-safe and never merges by accident.
// Run: node lib/domain/ingestion/entityResolution.unicode.test.mjs
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { normalizeName, resolveEntity, similarity } = require('./entityResolution');

let pass = 0; let fail = 0;
const check = (name, ok, d) => { if (ok) { pass += 1; console.log(`  ✅ ${name}`); } else { fail += 1; console.log(`  ❌ ${name}`, JSON.stringify(d)); } };

// Unchanged for ASCII names (backward compatible keys).
check('ASCII legal forms dropped as before', normalizeName('Sharma Traders Pvt. Ltd.') === 'sharma traders' && normalizeName('ACME Co.') === 'acme', normalizeName('Sharma Traders Pvt. Ltd.'));
check('punctuation collapsed as before', normalizeName('Iyer & Sons') === 'iyer sons');
check('"M/s" and "Messrs." before a firm name are a courtesy, not the name', normalizeName('M/s Kiran Electricals') === 'kiran electricals' && normalizeName('M/S. KIRAN ELECTRICALS PVT LTD') === 'kiran electricals' && normalizeName('Messrs. Iyer & Sons') === 'iyer sons' && normalizeName('Ms Kiran') === 'ms kiran');
// Previously "Müller" and "Mäller" both became "m ller" and were a 0.9 PROBABLE match.
check('Müller and Mäller differ', normalizeName('Müller GmbH') === 'müller' && normalizeName('Mäller GmbH') === 'mäller', [normalizeName('Müller GmbH'), normalizeName('Mäller GmbH')]);
check('Müller vs Mäller is not an exact-name match', resolveEntity({ name: 'Müller GmbH' }, { name: 'Mäller GmbH' }).reason !== 'exact normalized-name match with no independent identifier to corroborate');
// Previously every CJK name normalised to "" and never matched (duplicates created).
check('same Chinese company matches (legal form ignored)', resolveEntity({ name: '上海精密机械有限公司' }, { name: '上海精密机械' }).verdict === 'PROBABLE_MATCH');
check('two different Chinese companies are not an exact match', normalizeName('上海精密机械') !== normalizeName('深圳华强电子') && similarity('上海精密机械', '深圳华强电子') < 0.55);
check('Japanese ダ / タ one character apart are distinct keys', normalizeName('株式会社トヨダ部品') === 'トヨダ部品' && normalizeName('株式会社トヨタ部品') === 'トヨタ部品');
check('Arabic names compared, company word dropped', normalizeName('شركة الخليج للتجارة') === 'الخليج للتجارة');
check('full-width and half-width forms are one key (NFKC)', normalizeName('ＡＣＭＥ Ｌｔｄ') === 'acme');
check('Devanagari kept', normalizeName('शर्मा ट्रेडर्स') !== '' && normalizeName('शर्मा ट्रेडर्स') === normalizeName('शर्मा  ट्रेडर्स'));
check('similarity counts code points (one CJK edit in 6)', Math.abs(similarity('上海精密机械', '上海精密机器') - (1 - 1 / 6)) < 1e-9, similarity('上海精密机械', '上海精密机器'));
check('names are never CONFIRMED without an identifier', resolveEntity({ name: '上海精密机械' }, { name: '上海精密机械' }).verdict === 'PROBABLE_MATCH');
check('empty and punctuation-only names match nothing', normalizeName('—') === '' && similarity('—', '—') === 0);
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
