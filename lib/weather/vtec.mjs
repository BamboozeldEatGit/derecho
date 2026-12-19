// P-VTEC parsing: /k.aaa.cccc.pp.s.####.yymmddThhnnZ-yymmddThhnnZ/

const VTEC_RE = /\/?([OTEX])\.([A-Z]{3})\.([A-Z]{4})\.([A-Z]{2})\.([A-Z])\.(\d{4})\.(\d{6}T\d{4}Z)-(\d{6}T\d{4}Z)\/?/;

/** "261215T1012Z" → ISO, or null for the 000000T0000Z placeholder. */
export function vtecTime(s) {
  if (!s || /^0{6}T0{4}Z$/.test(s)) return null;
  const m = s.match(/^(\d{2})(\d{2})(\d{2})T(\d{2})(\d{2})Z$/);
  if (!m) return null;
  return new Date(Date.UTC(2000 + +m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString();
}

/**
 * Parse one VTEC string.
 * @param {string} raw
 */
export function parseVtec(raw) {
  const m = typeof raw === "string" ? raw.match(VTEC_RE) : null;
  if (!m) return null;
  const [, productClass, action, office, phenomenon, significance, etn, b, e] = m;
  return {
    raw,
    productClass,
    action,
    office,
    phenomenon,
    significance,
    etn,
    begin: vtecTime(b),
    end: vtecTime(e),
    untilFurtherNotice: /^0{6}T0{4}Z$/.test(e),
    eventKey: `${office}.${phenomenon}.${significance}.${etn}`,
  };
}

/** Parse every VTEC string in an alert's parameters. */
export function parseVtecList(list) {
  return (Array.isArray(list) ? list : list ? [list] : []).map(parseVtec).filter(Boolean);
}
