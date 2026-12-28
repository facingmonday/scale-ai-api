const { jsPDF } = require("jspdf");
const PowerPoint = require("pptxgenjs");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

// Reuse the fonts shipped with the classroom results PDF for international labels.
const fonts = new Map();
function addFonts(doc) {
  for (const [file, style] of [
    ["DejaVuSans.ttf", "normal"],
    ["DejaVuSans-Bold.ttf", "bold"],
  ]) {
    if (!fonts.has(file))
      fonts.set(
        file,
        readFileSync(
          join(__dirname, "../../apps/web/src/assets/fonts", file),
          "base64",
        ),
      );
    doc.addFileToVFS(file, fonts.get(file));
    doc.addFont(file, "DejaVu", style);
  }
}

const ink = "142D40",
  teal = "006C65",
  muted = "476176",
  pale = "EAF5F1";
const rules = {
  sum: "total",
  avg: "average",
  min: "minimum",
  max: "maximum",
  last: "latest",
};
const value = (s) => (s ? s.value + "  (n=" + s.n + ")" : "No data");
const note = (data) =>
  data.count +
  " business results, including " +
  data.automated +
  " automated decisions. Numeric values are class averages. n is the number of businesses with data.";
const historyNote =
  "Semester values apply each metric's rule to each business first. Trends show recent rounds, oldest first.";
const trend = (metric) =>
  metric.trend.join("   /   ") +
  (metric.shortened ? "   (compatible rounds only)" : "");

function pdf(type, title, sections, data) {
  const doc = new jsPDF({
    unit: "pt",
    format: "letter",
    putOnlyUsedFonts: true,
  });
  addFonts(doc);
  doc.setProperties({ title, author: "SCALE" });
  let y;
  function page() {
    if (y) doc.addPage();
    y = 80;
    doc.setFillColor("#" + teal).rect(0, 0, 612, 8, "F");
    doc
      .setFont("DejaVu", "bold")
      .setFontSize(11)
      .setTextColor("#" + teal);
    doc.text("SCALE     /     " + type.toUpperCase(), 48, 47);
    doc.setFont("DejaVu", "normal").setTextColor("#" + muted);
    doc.text(String(doc.getNumberOfPages()), 564, 751, { align: "right" });
  }
  function line(text, size, color, bold = false, keep = 0) {
    const font = () =>
      doc
        .setFont("DejaVu", bold ? "bold" : "normal")
        .setFontSize(size)
        .setTextColor("#" + color);
    const lines = font().splitTextToSize(text, 516);
    if (y + lines.length * size * 1.35 + keep > 728 && y > 80) page();
    for (const row of lines) {
      if (y + size > 728) page();
      font().text(row, 48, y);
      y += size * 1.35;
    }
    y += 5;
  }
  page();
  line(title, 26, ink, true, 70);
  for (const [heading, body] of sections) {
    const size = data ? 13 : 15;
    const lines = doc
      .setFont("DejaVu", "normal")
      .setFontSize(size)
      .splitTextToSize(body, 516);
    line(
      heading,
      13,
      teal,
      true,
      Math.min(540, lines.length * size * 1.35 + 8),
    );
    line(body, size, ink);
    y += 10;
  }
  if (data) {
    page();
    line("Class evidence", 23, ink, true);
    line(
      note(data) +
        (data.rounds > 1
          ? " " + historyNote
          : " This round is the semester baseline."),
      12,
      muted,
    );
    for (const metric of data.metrics) {
      const detail = ["Current   " + value(metric.current)];
      if (data.rounds > 1) {
        detail.push(
          "Semester (" + rules[metric.rule] + ")   " + value(metric.semester),
        );
        detail.push("Recent rounds   " + trend(metric));
      }
      y += 9;
      line(metric.label, 14, teal, true, 88);
      line(detail.join("\n"), 12, ink);
    }
  }
  return Buffer.from(doc.output("arraybuffer"));
}

function lesson(concept, body) {
  return pdf("Lesson plan", concept.topic, [
    ["Learning goal", body.objective],
    ["The principle", body.principle],
    ["An everyday example", body.example],
    ["Reason it through", body.reasoning],
    ["Check your understanding", body.check],
  ]);
}
function guide(challenge, concept, body, data) {
  return pdf(
    "Discussion guide   /   Teacher copy",
    challenge.title,
    [
      [concept.topic, concept.tradeoff],
      ["Open the discussion", body.opening],
      ["Connect to the results", body.evidence],
      ["Follow up", body.followUp],
      ["Apply it next round", body.nextDecision],
    ],
    data,
  );
}

// Native text boxes keep every heading, value and prompt editable in PowerPoint.
async function debrief(challenge, data, boards) {
  const deck = new PowerPoint();
  deck.layout = "LAYOUT_WIDE";
  deck.author = "SCALE";
  deck.title = challenge.title;
  const multi = data.rounds > 1;
  function slide(label, title, caption) {
    const s = deck.addSlide();
    const text = (str, x, y, w, h, fontSize, opts = {}) =>
      s.addText(String(str), {
        x,
        y,
        w,
        h,
        fontFace: "Aptos",
        fontSize,
        color: ink,
        margin: 0.04,
        fit: "shrink",
        valign: "middle",
        ...opts,
      });
    text("SCALE    /    " + label.toUpperCase(), 0.65, 0.32, 11, 0.34, 13, {
      color: teal,
      bold: true,
      charSpacing: 2,
    });
    text(title, 0.65, 0.82, 12, 0.85, 32, { bold: true });
    text(caption, 0.65, 6.6, 12, 0.58, 13, { color: muted });
    return text;
  }
  const first = slide("Class debrief", challenge.title, note(data));
  first(
    multi ? "What changed this round?" : "Our semester baseline",
    0.65,
    2.0,
    12,
    0.65,
    23,
    { color: teal, bold: true },
  );
  const focus = data.metrics
    .filter((m) => m.current)
    .sort((a, b) => Number(b.highlight) - Number(a.highlight))
    .slice(0, 3);
  focus.forEach((metric, i) => {
    const x = 0.65 + i * 4.11;
    first(metric.label, x, 3.05, 3.85, 0.6, 17, { bold: true });
    first(metric.current.value, x, 3.75, 3.85, 1.0, 27, {
      fill: { color: pale },
      bold: true,
      color: teal,
      align: "center",
    });
    first(
      metric.previous && !metric.shortened
        ? "Previous round   " + value(metric.previous)
        : metric.current.range
          ? "Range   " + metric.current.range
          : "n = " + metric.current.n,
      x,
      4.9,
      3.85,
      0.6,
      15,
    );
  });
  first(
    "Which decisions might explain these results? What evidence would you need?",
    0.65,
    5.74,
    12,
    0.52,
    19,
  );
  function table(label, title, caption, widths, headings, rows) {
    for (let start = 0; start < rows.length; start += 5) {
      const text = slide(label, title, caption);
      const group = [headings, ...rows.slice(start, start + 5)];
      group.forEach((row, i) => {
        let x = 0.65;
        row.forEach((cell, j) => {
          text(cell, x, 1.85 + i * 0.75, widths[j], 0.72, i ? 17 : 14, {
            bold: !i || !j,
            margin: 0.1,
            color: !i ? "FFFFFF" : ink,
            fill: { color: !i ? teal : i % 2 ? pale : "F5F8FA" },
          });
          x += widths[j];
        });
      });
    }
  }
  table(
    "Performance",
    "This challenge",
    note(data),
    [4.2, 4.1, 3.7],
    ["Metric", "Class result", "Range"],
    data.metrics.map((m) => [
      m.label,
      value(m.current),
      m.current?.range || "—",
    ]),
  );
  if (multi)
    table(
      "Performance",
      "Semester to date",
      historyNote,
      [2.9, 1.55, 3.1, 4.45],
      ["Metric", "Rule", "Class result", "Last three rounds or fewer"],
      data.metrics.map((m) => [
        m.label,
        rules[m.rule],
        value(m.semester),
        trend(m),
      ]),
    );
  for (const board of boards) {
    table(
      "Class leaderboard",
      board.label,
      "Student leaderboard  /  " +
        (board.direction === "asc" ? "Lowest" : "Highest") +
        " value first",
      [1.4, 6.7, 3.9],
      ["Rank", "Business", "Result"],
      board.rows.map((row) => [row.rank, row.shop, row.score]),
    );
  }
  return Buffer.from(
    await deck.write({ outputType: "nodebuffer", compression: true }),
  );
}

module.exports = { lesson, guide, debrief };
