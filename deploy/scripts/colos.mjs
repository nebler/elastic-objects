/** Data centres by the location hint they satisfy. Not complete: an unknown code is reported as "?", never guessed.
 * Cloudflare does not publish where "enam" ends, so the central US (DFW, IAH, MCI, ...) is "?" too. */
const BY_HINT = {
  enam: "IAD EWR BOS ATL MIA ORD YYZ YUL DTW PHL CLT CMH IND JAX TPA PIT BNA RIC BUF BGR ORF RDU",
  wnam: "SJC SFO LAX SEA PDX DEN PHX LAS SAN SLC YVR SMF YYC HNL ANC",
  weur: "LHR AMS FRA CDG MAD MXP DUB ZRH BRU MAN MRS LIS BCN DUS HAM MUC GVA LUX EDI OSL ARN CPH FCO STR TXL BER LYS",
  eeur: "WAW PRG VIE BUD OTP SOF HEL TLL RIX VNO KBP BEG ZAG BTS ATH IST SKP TIA KIV",
  "apac-ne": "NRT KIX ICN TPE HKG FUK OKA",
  "apac-se": "SIN KUL BKK CGK MNL SGN HAN BOM DEL MAA BLR HYD CCU",
  oc: "SYD MEL BNE PER AKL ADL CBR CHC",
  sam: "GRU GIG EZE SCL BOG LIM CWB POA FOR UIO MDE BSB",
  me: "DXB DOH BAH KWI RUH JED TLV AMM MCT",
  afr: "JNB CPT DUR NBO LOS CAI ACC MBA DKR",
};
const HINT = Object.fromEntries(Object.entries(BY_HINT).flatMap(([h, s]) => s.split(" ").map((c) => [c, h])));
export const hintOf = (colo) => HINT[colo] ?? "?";
/** Did an object that asked for `region` land there? Null: cannot tell. */
const WANT = { "us-east": ["enam"], "us-west": ["wnam"], eu: ["weur"], asia: ["apac-ne", "apac-se"], sa: ["sam"] };
export const honoured = (region, colo) => (hintOf(colo) === "?" ? null : WANT[region].includes(hintOf(colo)));
