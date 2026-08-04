import fs from "node:fs";

const keep = new Set([
  "2084371856736600095",
  "2084272418756219209",
  "2084200894288281662",
  "2084410347726004534",
  "2083033961786490913",
  "2084068638030791089",
  "2084055853414621571",
  "2084375293892956366",
  "2083438823548293140",
  "2082720873908494456",
  "2082513405219631384",
  "2082578803189268855",
]);

const rows = JSON.parse(fs.readFileSync("outputs/current-run/filtered-rows.json", "utf8"));
const deduped = rows.filter((row) => keep.has(row[2].replace(/^'/, "")));
const tsv = deduped.map((row) => row.join("\t")).join("\n") + "\n";
fs.writeFileSync("outputs/current-run/deduped-rows.tsv", tsv);
fs.writeFileSync("outputs/current-run/deduped-rows.json", JSON.stringify(deduped, null, 2));
console.log(`rows=${deduped.length}`);
for (const row of deduped) console.log(`${row[2]} | ${row[9]} | ${row[5]} | ${row[3]}`);
