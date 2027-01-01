// Offline build utility. See docs/plate-recognizer.md for pinned input and license.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { decode } from 'fast-png';

const [root, legacy] = process.argv.slice(2);
for (const [folder, version] of [[root, '14.15.0'], [legacy, '3.13.0']]) {
  if (!folder || JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')).version !== version) {
    throw new Error('Indique le dossier extrait de simple-icons ' + version + '.');
  }
}
const names = [
  'Alfa Romeo', 'Audi', 'BMW', 'Chevrolet', 'Citroën', 'Dacia', 'DS Automobiles', 'Fiat', 'Ford',
  'Honda', 'Hyundai', 'Jeep', 'Kia', 'Land Rover', 'Mazda', 'Mercedes-Benz', 'Mini', 'Mitsubishi',
  'Nissan', 'Opel', 'Peugeot', 'Porsche', 'Renault', 'SEAT', 'Škoda', 'Subaru', 'Suzuki', 'Tesla',
  'Toyota', 'Volkswagen', 'Volvo',
];

function signature(path) {
  const size = 96;
  const { data, channels } = decode(execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), path], { timeout: 5000 }));
  if (channels !== 4) throw new Error('Le SVG doit être transparent.');
  const alpha = (x, y) => x < 0 || y < 0 || x >= size || y >= size ? 0 : data[(y * size + x) * 4 + 3];
  const points = [];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = alpha(x + 1, y) - alpha(x - 1, y);
      const dy = alpha(x, y + 1) - alpha(x, y - 1);
      if (Math.hypot(dx, dy) < 160) continue;
      // Direction modulo 180 degrees makes chrome on dark and dark on white equivalent.
      const angle = Math.round(Math.atan2(dy, dx) * 128 / Math.PI);
      points.push([x, y, (angle + 128) % 128]);
    }
  }
  if (!points.length) throw new Error('Aucun contour.');
  const samples = Array.from({ length: 128 }, (_, i) => points[Math.floor(i * points.length / 128)]);
  return Buffer.from(samples.flat()).toString('base64');
}

const signatures = [];
for (const name of names) {
  const slug = name === 'Mercedes-Benz' ? 'mercedes' : name.normalize('NFD').replace(/[^a-zA-Z]/g, '').toLowerCase();
  const points = signature(join(root, 'icons', slug + '.svg'));
  signatures.push({ name, points });
  if (['Citroën', 'Kia', 'Nissan', 'Peugeot', 'Renault', 'Volkswagen'].includes(name)) {
    const previous = signature(join(legacy, 'icons', slug + '.svg'));
    if (previous !== points) signatures.push({ name, points: previous });
  }
}
writeFileSync('vehicleLogos.json', '[\n' + signatures.map((item) => '  ' + JSON.stringify(item)).join(',\n') + '\n]\n');
