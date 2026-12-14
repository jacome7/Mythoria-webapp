import { useCallback, useEffect, useRef, useState } from 'react';

type SaveStatus = 'saving' | 'saved' | 'error' | 'invalidFiscalNumber';

export function useProfileSave<Field extends string>() {
  const [status, setStatus] = useState<Partial<Record<Field, SaveStatus>>>({});
  const pending = useRef(
    new Map<
      Field,
      { value: string | null; authorId: string; timer?: ReturnType<typeof setTimeout> }
    >(),
  );
  const writing = useRef(new Set<Field>());

  // Different fields can be saved independently. Serialize writes to the same field
  // so an earlier response can never undo a more recent edit.
  const flush = useCallback(async (field: Field) => {
    const queue = pending.current;
    const entry = queue.get(field);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.timer = undefined;
    if (writing.current.has(field)) return;
    writing.current.add(field);
    try {
      while (queue.has(field)) {
        const next = queue.get(field)!;
        if (next.timer) break;
        queue.delete(field);
        let outcome: SaveStatus = 'error';
        try {
          const response = await fetch('/api/profile', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ expectedAuthorId: next.authorId, [field]: next.value }),
            keepalive: true,
          });
          const result = await response.json();
          if (response.ok && result.success === true) outcome = 'saved';
          else if (result.error === 'invalid_pt_fiscal_number') outcome = 'invalidFiscalNumber';
        } catch {
          // Keep the draft and offer an explicit retry beside the affected field.
        }
        if (!queue.has(field)) setStatus((previous) => ({ ...previous, [field]: outcome }));
      }
    } finally {
      writing.current.delete(field);
    }
  }, []);

  const save = (field: Field, value: string | null, authorId: string, immediate = false) => {
    clearTimeout(pending.current.get(field)?.timer);
    setStatus((previous) => ({ ...previous, [field]: 'saving' }));
    pending.current.set(field, {
      value,
      authorId,
      timer: immediate ? undefined : setTimeout(() => void flush(field), 700),
    });
    if (immediate) void flush(field);
  };

  useEffect(() => {
    const queue = pending.current;
    const flushAll = () => {
      for (const field of queue.keys()) void flush(field);
    };
    window.addEventListener('pagehide', flushAll);
    return () => {
      window.removeEventListener('pagehide', flushAll);
      flushAll();
    };
  }, [flush]);

  return { status, save, flush };
}
