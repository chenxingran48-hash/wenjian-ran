import XLSX from "xlsx";

const inputPath = process.argv[2];
if (!inputPath) {
  console.error("缺少 Excel 文件路径");
  process.exit(1);
}

const workbook = XLSX.readFile(inputPath, { cellDates: false });
const sheetName = workbook.SheetNames.includes("总表")
  ? "总表"
  : workbook.SheetNames[0];
const sheet = workbook.Sheets[sheetName];
const values = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" }).slice(0, 500);
const headers = values[0] || [];
const rows = values.slice(1);

function findHeader(names) {
  return headers.findIndex(header => names.includes(String(header).trim()));
}

const nameIndex = findHeader(["昵称", "名字", "name", "Name"]);
const realmIndex = findHeader(["位面", "realm", "Realm"]);
const unitIndex = findHeader(["单位", "战力单位"]);
const powerHeaders = ["换算战力(亿)", "换算战力", "战力(亿)", "战力", "power", "Power"];
const powerIndex = findHeader(powerHeaders);
const powerHeader = powerIndex >= 0 ? String(headers[powerIndex]).trim() : "";

function parsePower(value, unit) {
  if (typeof value === "number") return unit === "万亿" ? value * 10000 : value;
  const text = String(value || "").replace(/,/g, "").trim();
  const match = text.match(/(\d+(?:\.\d+)?)\s*(万亿|亿)?/);
  if (!match) return NaN;
  const num = Number(match[1]);
  const finalUnit = match[2] || unit;
  return finalUnit === "万亿" ? num * 10000 : num;
}

const items = rows.map(row => ({
  name: String(row[nameIndex] || "").trim(),
  realm: String(row[realmIndex] || "").trim(),
  power: parsePower(row[powerIndex], /换算|战力\(亿\)/.test(powerHeader) ? "亿" : (unitIndex >= 0 ? String(row[unitIndex] || "").trim() : ""))
})).filter(item => item.name && item.realm && Number.isFinite(item.power));

process.stdout.write(JSON.stringify({ items }));
