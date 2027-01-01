import QRCode from "qrcode";

/**
 * Generates a real, ISO/IEC 18004 scannable QR code bit matrix (`boolean[][]`)
 * encoding the exact `payload` URL with Medium (15%) error correction.
 */
export function buildMatrixCells(payload: string): boolean[][] {
  const safePayload = payload && payload.trim() ? payload.trim() : "https://orbitplanet.xyz";
  const qr = QRCode.create(safePayload, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const grid: boolean[][] = [];

  for (let y = 0; y < size; y++) {
    const row: boolean[] = new Array<boolean>(size);
    const offset = y * size;
    for (let x = 0; x < size; x++) {
      row[x] = Boolean(data[offset + x]);
    }
    grid.push(row);
  }

  return grid;
}
