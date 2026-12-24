const GOVERNORATES = [
  ['cairo','Cairo',120],['giza','Giza',120],['alexandria','Alexandria',170],['qalyubia','Qalyubia',140],
  ['dakahlia','Dakahlia',190],['sharqia','Sharqia',180],['gharbia','Gharbia',190],['monufia','Monufia',170],
  ['beheira','Beheira',190],['kafr-el-sheikh','Kafr El Sheikh',210],['damietta','Damietta',210],['port-said','Port Said',210],
  ['ismailia','Ismailia',200],['suez','Suez',190],['faiyum','Faiyum',180],['beni-suef','Beni Suef',210],
  ['minya','Minya',230],['asyut','Asyut',260],['sohag','Sohag',280],['qena','Qena',300],['luxor','Luxor',320],
  ['aswan','Aswan',340],['red-sea','Red Sea',320],['new-valley','New Valley',360],['matrouh','Matrouh',320],
  ['north-sinai','North Sinai',340],['south-sinai','South Sinai',340]
].map(([id,name,fee])=>({id,name,fee,active:true,eta:'Estimated 28 calendar days'}));

function asNumber(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
function normalizeZoneId(value='') { return String(value||'').trim().toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,''); }
function defaultZones() { return GOVERNORATES.map(z => ({...z})); }

function normalizeZones(zones) {
  const src = Array.isArray(zones) && zones.length ? zones : defaultZones();
  const map = new Map();
  for (const z of src) {
    const name = String(z?.name || '').trim();
    if (!name) continue;
    const id = normalizeZoneId(z?.id || name);
    map.set(id, {
      id,
      name: name.slice(0,120),
      fee: Math.max(0, asNumber(z.fee, 0)),
      eta: String(z.eta || 'Estimated 28 calendar days').trim().slice(0,120) || 'Estimated 28 calendar days',
      active: z.active !== false
    });
  }
  for (const z of defaultZones()) if (!map.has(z.id)) map.set(z.id, z);
  return [...map.values()];
}

function normalizeOptions(options) {
  const src = Array.isArray(options) ? options : [];
  const normalized = src.map((o, i) => ({
    id: normalizeZoneId(o?.id || o?.name || `option-${i+1}`) || `option-${i+1}`,
    name: String(o?.name || `Option ${i+1}`).trim().slice(0,120) || `Option ${i+1}`,
    fee_adjustment: Math.max(0, asNumber(o?.fee_adjustment, 0)),
    active: o?.active !== false
  })).filter(o => o.name);
  return normalized.length ? normalized : [{ id: 'standard', name: 'Standard delivery', fee_adjustment: 0, active: true }];
}

function normalizeShippingSettings(input = {}) {
  return {
    id: 'default',
    is_active: input.is_active !== false,
    currency: 'EGP',
    free_shipping_threshold: Math.max(0, asNumber(input.free_shipping_threshold, 0)),
    default_fee: Math.max(0, asNumber(input.default_fee, 0)),
    zones: normalizeZones(input.zones),
    options: normalizeOptions(input.options),
    updated_at: new Date().toISOString()
  };
}

function calculateShipping(subtotal, settings, zoneId, optionId) {
  const normalized = normalizeShippingSettings(settings);
  const zones = normalized.zones.filter(z => z.active !== false);
  const options = normalized.options.filter(o => o.active !== false);
  const zone = zones.find(z => z.id === normalizeZoneId(zoneId)) || null;
  const option = options.find(o => o.id === normalizeZoneId(optionId)) || options[0] || null;
  if (!zone) { const err = new Error('Please select a valid governorate for shipping.'); err.status = 400; throw err; }
  const base = Math.max(0, asNumber(zone.fee, normalized.default_fee));
  const adj = option ? Math.max(0, asNumber(option.fee_adjustment, 0)) : 0;
  const threshold = Math.max(0, asNumber(normalized.free_shipping_threshold, 0));
  const shippingFee = threshold > 0 && subtotal >= threshold ? 0 : base + adj;
  return {
    shipping_fee: shippingFee,
    zone: { id: zone.id, name: zone.name, eta: zone.eta || 'Estimated 28 calendar days', fee: base },
    option: option ? { id: option.id, name: option.name, fee_adjustment: adj } : null
  };
}

module.exports = { GOVERNORATES, normalizeShippingSettings, calculateShipping, normalizeZones, normalizeOptions };
