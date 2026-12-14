import { createElement, useContext, type CSSProperties } from 'react';
import { SessionActivity } from './sessionActivity';
import { COLORS } from './theme';

export function EntryDateTimeControl({ value, disabled, onChange }: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const activity = useContext(SessionActivity);
  const date = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
  const selected = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = (part: number) => String(part).padStart(2, '0');
  const dateValue = `${selected.getFullYear()}-${pad(selected.getMonth() + 1)}-${pad(selected.getDate())}`;
  const timeValue = `${pad(selected.getHours())}:${pad(selected.getMinutes())}`;
  const style: CSSProperties = {
    boxSizing: 'border-box', width: '100%', minWidth: 0, height: 46,
    padding: '0 10px', color: COLORS.ink, backgroundColor: COLORS.white,
    border: `1px solid ${COLORS.border}`, borderRadius: 12, font: 'inherit', fontSize: 14,
  };

  function update(mode: 'date' | 'time', nextValue: string) {
    if (!nextValue) return;
    activity();
    const next = new Date(selected);
    if (mode === 'date') {
      const [year, month, day] = nextValue.split('-').map(Number);
      next.setFullYear(year, month - 1, day);
    } else {
      const [hours, minutes] = nextValue.split(':').map(Number);
      next.setHours(hours, minutes, 0, 0);
    }
    onChange(`${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())} ${pad(next.getHours())}:${pad(next.getMinutes())}`);
  }

  return (
    <div style={{ display: 'flex', gap: 8 }}>
      {createElement('input', {
        type: 'date', 'aria-label': 'Date d’entrée', disabled, value: dateValue, style,
        onChange: (event: { currentTarget: { value: string } }) => update('date', event.currentTarget.value),
      })}
      {createElement('input', {
        type: 'time', 'aria-label': 'Heure d’entrée', disabled, value: timeValue, style,
        onChange: (event: { currentTarget: { value: string } }) => update('time', event.currentTarget.value),
      })}
    </div>
  );
}
