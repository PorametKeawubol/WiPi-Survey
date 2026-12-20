import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { message } from './walkModel';

type ImagePlan = { jpeg: string; ratio: number };

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Not enough memory to render this plan.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

function encode(canvas: HTMLCanvasElement): ImagePlan {
  for (const quality of [0.9, 0.75, 0.55, 0.35]) {
    const jpeg = canvas.toDataURL('image/jpeg', quality).split(',')[1];
    if (jpeg && jpeg.length <= 2_000_000) return { jpeg, ratio: canvas.height / canvas.width };
  }
  throw new Error('This plan is too detailed to save. Upload a smaller image.');
}

async function drawPage(document: PDFDocumentProxy, page: number) {
  const sheet = await document.getPage(page);
  try {
    const base = sheet.getViewport({ scale: 1 });
    const viewport = sheet.getViewport({ scale: 2400 / Math.max(base.width, base.height) });
    const { canvas } = surface(viewport.width, viewport.height);
    await sheet.render({ canvas, viewport }).promise;
    return encode(canvas);
  } finally {
    sheet.cleanup();
  }
}

export default function WalkImport({ apply }: { apply: (plan: ImagePlan) => void }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState('1');
  const [plan, setPlan] = useState<ImagePlan>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<PDFDocumentLoadingTask | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void task.current?.destroy();
    };
  }, []);

  async function load(file?: File) {
    setBusy(true);
    setError('');
    setPlan(undefined);
    try {
      if (!file && pdf) {
        setPlan(await drawPage(pdf, Number(page)));
        return;
      }
      if (!file) return;
      setPdf(undefined);
      setPage('1');
      await task.current?.destroy();
      task.current = null;
      if (file.size > 32 * 1024 * 1024) throw new Error('Choose a file smaller than 32 MiB.');
      const header = new Uint8Array(await file.slice(0, 5).arrayBuffer());
      if (String.fromCharCode(...header) === '%PDF-') {
        const [library, data] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), file.arrayBuffer()]);
        if (!mounted.current) return;
        library.GlobalWorkerOptions.workerSrc = worker;
        task.current = library.getDocument({ data, useSystemFonts: true });
        const document = await task.current.promise;
        setPdf(document);
        setPlan(await drawPage(document, 1));
      } else {
        if (!(header[0] === 255 && header[1] === 216 || header[0] === 137 && header[1] === 80)) {
          throw new Error('Choose a PNG, JPEG or PDF floor plan.');
        }
        const bitmap = await createImageBitmap(file);
        try {
          const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
          const { canvas, context } = surface(bitmap.width * scale, bitmap.height * scale);
          context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          setPlan(encode(canvas));
        } finally {
          bitmap.close();
        }
      }
    } catch (cause) {
      setError(`Cannot render plan: ${message(cause)}`);
    } finally {
      setBusy(false);
    }
  }

  return <div className="walk-import">
    <label className="field">Floor plan · PNG, JPEG or PDF
      <input type="file" accept=".png,.jpg,.jpeg,.pdf" disabled={busy} onChange={event => {
        const file = event.target.files?.[0];
        if (file) void load(file);
        event.target.value = '';
      }} />
    </label>
    {pdf && <form className="row" onSubmit={event => { event.preventDefault(); void load(); }}>
      <label>Page <input aria-label="PDF page" type="number" min={1} max={pdf.numPages} required disabled={busy}
        value={page} onChange={event => { setPage(event.target.value); setPlan(undefined); }} /> of {pdf.numPages}</label>
      <button disabled={busy}>Preview page</button>
    </form>}
    {busy && <span role="status">Rendering preview…</span>}
    {error && <span role="alert" className="error">{error}</span>}
    {plan && <div className="row">
      <img src={`data:image/jpeg;base64,${plan.jpeg}`} alt="Floor plan preview" />
      <button className="primary" onClick={() => apply(plan)}>Use {pdf ? `page ${page}` : 'image'}</button>
    </div>}
  </div>;
}
