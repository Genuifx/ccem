export type ChangeLetter = 'A' | 'D' | 'R' | 'M';

export function statusMark(status: string): { letter: ChangeLetter; className: string } {
  const value = status.toLowerCase();
  if (value.includes('add') || value.includes('untrack') || value === 'a' || value === '??') {
    return { letter: 'A', className: 'text-success' };
  }
  if (value.includes('delet') || value === 'd') {
    return { letter: 'D', className: 'text-destructive' };
  }
  if (value.includes('renam') || value === 'r') {
    return { letter: 'R', className: 'text-primary' };
  }
  return { letter: 'M', className: 'text-warning' };
}
