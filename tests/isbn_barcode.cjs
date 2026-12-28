const assert = require("node:assert/strict");
const ZXing = require("../web/vendor/zxing-0.21.3.min.js");

// EAN-13 encoding for 9780593193259, the ISBN of Hand to Hold.
const left = ["0001101", "0011001", "0010011", "0111101", "0100011",
  "0110001", "0101111", "0111011", "0110111", "0001011"];
const digits = "9780593193259";
const parity = "LGGLGL";
const invert = bits => bits.replace(/[01]/g, bit => bit === "0" ? "1" : "0");
const first = [...digits.slice(1, 7)].map((digit, index) =>
  parity[index] === "L" ? left[digit] : [...invert(left[digit])].reverse().join(""));
const last = [...digits.slice(7)].map(digit => invert(left[digit]));
const bits = "0".repeat(14) + "101" + first.join("") + "01010" + last.join("") + "101" + "0".repeat(14);
const width = bits.length * 4;
const height = 100;
const pixels = new Uint8ClampedArray(width * height * 4);
for (let i = 0; i < pixels.length; i += 4) {
  const value = bits[Math.floor((i / 4 % width) / 4)] === "1" ? 0 : 255;
  pixels.set([value, value, value, 255], i);
}
const canvas = { width, height, getContext: () => ({ getImageData: () => ({ data: pixels }) }) };
const source = new ZXing.HTMLCanvasElementLuminanceSource(canvas);
const result = new ZXing.EAN13Reader().decode(new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(source)));
assert.equal(result.getText(), digits);
assert.match(require("node:fs").readFileSync("web/service-worker.js", "utf8"), /"\.\/vendor\/zxing-0\.21\.3\.min\.js"/);
console.log("Bundled decoder read the EAN-13 image with no network or native BarcodeDetector.");
