/* scripts/compile.js — compiles the app's JSX ahead of time into
   app.compiled.json, exactly as the loader in index.html would compile it in
   the browser (same Babel version, same settings, same file order), and
   names it by the same hash of the sources. A phone then opens an update
   straight away instead of downloading Babel (3MB) and compiling first.

     node scripts/compile.js           write app.compiled.json
     node scripts/compile.js --check   only say whether it's up to date

   The Compile workflow runs this on every push to main that changes the
   code and commits the result, so branches and pull requests leave
   app.compiled.json alone (two of them regenerating it would conflict). A
   stale or missing file is harmless: its hash no longer matches, and the
   loader compiles in the browser as before. */
"use strict";

const fs = require("fs");
const path = require("path");
const Babel = require("@babel/standalone");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "app.compiled.json");

// The loader's own settings, read from index.html so the two can't drift.
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const grab = (re, what) => {
  const m = html.match(re);
  if (!m) throw new Error(`index.html: couldn't find the loader's ${what}`);
  return m[1];
};
const FILES = JSON.parse(
  grab(/var FILES = (\[[\s\S]*?\]);/, "FILES").replace(/,\s*\]/, "]"),
);
const OPTIONS = new Function(
  "return " + grab(/var OPTIONS = (\{[\s\S]*?\n {8}\});/, "OPTIONS"),
)();
const COMPILER = JSON.parse(grab(/var COMPILER = ("[^"]*");/, "COMPILER"));
const hash = new Function(
  "return " + grab(/var hash = (function \(s\) \{[\s\S]*?\n {8}\});/, "hash"),
)();

if (!COMPILER.includes("babel " + Babel.version + ";")) {
  throw new Error(
    `index.html compiles with "${COMPILER}" but this is Babel ${Babel.version}: install the same version`,
  );
}

const sources = FILES.map((f) => fs.readFileSync(path.join(ROOT, f), "utf8"));
// What the loader hashes: see index.html.
const key = hash(COMPILER + "\n" + sources.join("\n\u0000\n"));

let current = null;
try {
  current = JSON.parse(fs.readFileSync(OUT, "utf8")).key;
} catch {
  current = null;
}

if (process.argv.includes("--check")) {
  console.log(
    current === key
      ? "app.compiled.json is up to date"
      : "app.compiled.json is out of date (the Compile workflow updates it on main)",
  );
  process.exit(0);
}

const codes = sources.map(
  (src, i) => Babel.transform(src, { filename: FILES[i], ...OPTIONS }).code,
);
fs.writeFileSync(OUT, JSON.stringify({ key, compiler: COMPILER, codes }));
console.log(
  `app.compiled.json: ${FILES.length} files, ${Math.round(fs.statSync(OUT).size / 1024)}KB, key ${key}`,
);
