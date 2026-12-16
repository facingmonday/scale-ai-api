// Keep exported IDs as text, including UTF-16 tab-delimited Blackboard .xls files.
export async function readCourseFile(file: File): Promise<string[][]> {
  if (file.size > 5 * 1024 * 1024)
    throw new Error("Choose a file smaller than 5 MB.");
  const XLSX = await import("xlsx");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const binary = (bytes[0] === 0x50 && bytes[1] === 0x4b) || bytes[0] === 0xd0;
  const encoding =
    bytes[0] === 255 ? "utf-16le" : bytes[0] === 254 ? "utf-16be" : "utf-8";
  const book = binary
    ? XLSX.read(bytes, { type: "array", sheetRows: 10002 })
    : XLSX.read(new TextDecoder(encoding, { fatal: true }).decode(bytes), {
        type: "string",
        raw: true,
        sheetRows: 10002,
      });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.["!ref"]) throw new Error("No data found in the first sheet.");
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  if (
    range.e.r > 10000 ||
    range.e.c > 1000 ||
    (range.e.r + 1) * (range.e.c + 1) > 1200000
  )
    throw new Error("Choose a smaller sheet.");
  const rows = XLSX.utils.sheet_to_json<string[]>(sheet, {
    header: 1,
    raw: false,
    blankrows: false,
    defval: "",
  });
  if (rows.length < 2)
    throw new Error("Include a header and at least one student.");
  return rows;
}
export function saveFile(file: Blob, name: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export const fields = {
  email: ["email", "emailaddress", "universityemail", "studentemail"],
  studentId: ["studentid", "id", "universityid", "studentnumber", "sisuserid"],
  lmsUsername: [
    "username",
    "lmsusername",
    "userid",
    "loginid",
    "blackboardusername",
  ],
  firstName: ["firstname", "givenname"],
  lastName: ["lastname", "surname"],
  section: ["section", "group", "coursesection"],
};
export function mapHeaders(header: string[]) {
  return Object.fromEntries(
    Object.entries(fields).map(([key, aliases]) => {
      const matches = header.flatMap((v, i) =>
        aliases.includes(v.toLowerCase().replace(/[^a-z0-9]/g, "")) ? [i] : [],
      );
      return [key, matches.length === 1 ? matches[0] : -1];
    }),
  );
}
export function mappedRows(table: string[][], mapping: Record<string, number>) {
  return table
    .slice(1)
    .map((row) =>
      Object.fromEntries(
        Object.entries(mapping).map(([key, i]) => [key, row[i] || ""]),
      ),
    );
}
