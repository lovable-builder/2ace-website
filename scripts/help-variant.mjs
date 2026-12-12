// The customer guide's section numbers are renumbered when it is built, so the guide never skips a number.
export function variant(html) {
  let n = 0;
  return html.replace(/<h2>\d+\.\s/g, () => `<h2>${++n}. `);
}
