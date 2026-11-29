import { Router, Request, Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { requireUserKey } from '../middleware/auth.middleware.js';
import { withFileLock } from '../services/dataService.js';
import { logError } from '../utils/logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const router = Router();

const DATA_DIR = path.join(__dirname, '../../data');
const LAYOUTS_FILE = path.join(DATA_DIR, 'print_layouts.json');

interface PrintLabelFieldLayout {
  x: number;
  y: number;
  fontSize: number;
}

interface PrintLabelLayout {
  name: string;
  labelsPerPage: 20 | 30;
  fields: Record<string, PrintLabelFieldLayout>;
}

async function readLayouts(): Promise<PrintLabelLayout[]> {
  try {
    const data = await fs.readFile(LAYOUTS_FILE, 'utf-8');
    return JSON.parse(data);
  } catch {
    return [];
  }
}

async function writeLayouts(layouts: PrintLabelLayout[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(LAYOUTS_FILE, JSON.stringify(layouts, null, 2), 'utf-8');
}

// List all layouts
router.get('/', async (_req: Request, res: Response): Promise<void> => {
  try {
    const layouts = await readLayouts();
    res.json({ success: true, layouts });
  } catch (err) {
    logError('Failed to read print layouts:', String(err));
    res.status(500).json({ success: false, error: { message: 'Failed to read layouts' } });
  }
});

// Shape check for POST bodies (audit S1): stored layouts are served to every
// client on the public GET, so nothing unvalidated may be persisted.
// Returns an error message, or null when the layout is acceptable.
function validateLayout(data: unknown): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return 'A layout object is required';
  const layout = data as Record<string, unknown>;
  if (typeof layout.name !== 'string' || layout.name.length === 0 || layout.name.length > 100 || /[\u0000-\u001f\u007f]/.test(layout.name)) {
    return 'layout.name must be a string (1-100 chars, no control characters)';
  }
  if (layout.labelsPerPage !== 20 && layout.labelsPerPage !== 30) {
    return 'layout.labelsPerPage must be 20 or 30';
  }
  const fields = layout.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    return 'layout.fields must be an object of field layouts';
  }
  const keys = Object.keys(fields as Record<string, unknown>);
  if (keys.length > 50) return 'layout.fields must contain at most 50 entries';
  if (typeof layout.marginTop !== 'number' || !Number.isFinite(layout.marginTop)) return 'layout.marginTop must be a finite number';
  if (typeof layout.marginBottom !== 'number' || !Number.isFinite(layout.marginBottom)) return 'layout.marginBottom must be a finite number';
  const offsets = layout.columnOffsets;
  if (!Array.isArray(offsets) || offsets.length > 20 || !offsets.every(v => typeof v === 'number' && Number.isFinite(v))) {
    return 'layout.columnOffsets must be an array of at most 20 finite numbers';
  }
  const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
  for (const key of keys) {
    if (key.length > 60 || /[\u0000-\u001f\u007f]/.test(key)) {
      return 'layout.fields keys must be short plain strings';
    }
    const f = (fields as Record<string, unknown>)[key] as Record<string, unknown> | null;
    if (!f || typeof f !== 'object' || !num(f.x) || !num(f.y) || !num(f.fontSize) || (f.fontSize as number) < 1 || (f.fontSize as number) > 200) {
      return `layout.fields["${key}"] requires finite numeric x, y and fontSize (1-200)`;
    }
  }
  return null;
}

// Create or update layout
router.post('/', requireUserKey, async (req: Request, res: Response): Promise<void> => {
  try {
    const layoutError = validateLayout(req.body);
    if (layoutError) {
      res.status(400).json({ success: false, error: { message: layoutError } });
      return;
    }
    const layout: PrintLabelLayout = req.body;

    // Bounded store (audit S1): cap layout count for new names
    const preexisting = (await readLayouts()).some(l => l.name === layout.name && l.labelsPerPage === layout.labelsPerPage);
    if (!preexisting) {
      const count = (await readLayouts()).length;
      if (count >= 100) {
        res.status(400).json({ success: false, error: { message: 'Layout limit reached (100) — delete unused layouts first' } });
        return;
      }
    }

    // Read-modify-write as one transaction so concurrent saves can't lose layouts
    await withFileLock(async () => {
      const layouts = await readLayouts();
      const idx = layouts.findIndex(l => l.name === layout.name && l.labelsPerPage === layout.labelsPerPage);
      if (idx >= 0) {
        layouts[idx] = layout;
      } else {
        layouts.push(layout);
      }
      await writeLayouts(layouts);
    });
    res.json({ success: true, layout });
  } catch (err) {
    logError('Failed to save print layout:', String(err));
    res.status(500).json({ success: false, error: { message: 'Failed to save layout' } });
  }
});

// Delete layout
router.delete('/:name', requireUserKey, async (req: Request, res: Response): Promise<void> => {
  try {
    await withFileLock(async () => {
      const layouts = await readLayouts();
      const filtered = layouts.filter(l => l.name !== req.params.name);
      if (filtered.length === layouts.length) {
        res.status(404).json({ success: false, error: { message: 'Layout not found' } });
        return;
      }
      await writeLayouts(filtered);
      res.json({ success: true });
    });
  } catch (err) {
    logError('Failed to delete print layout:', String(err));
    res.status(500).json({ success: false, error: { message: 'Failed to delete layout' } });
  }
});

export { router };
