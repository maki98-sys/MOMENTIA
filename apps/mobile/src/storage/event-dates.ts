const LOCAL_DATE_TIME = /^(\\d{4})-(\\d{2})-(\\d{2})[ T](\\d{2}):(\\d{2})$/;

export function parseLocalEventDateTime(value: string): string | null {
  const normalized = value.trim();
  if (!normalized) return null;

  const match = LOCAL_DATE_TIME.exec(normalized);
  if (!match) {
    throw new Error('Usa fecha y hora válidas, por ejemplo 2026-12-31 18:00.');
  }

  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);

  if (year < 2000 || year > 2100 || month < 1 || month > 12
    || day < 1 || day > 31 || hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error('La fecha u hora del evento no es válida.');
  }

  // Construct in the device's local timezone, then reject Date's silent rollover
  // (for example, February 31) and nonexistent local times during DST changes.
  const parsed = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (parsed.getFullYear() !== year || parsed.getMonth() !== month - 1
    || parsed.getDate() !== day || parsed.getHours() !== hour || parsed.getMinutes() !== minute) {
    throw new Error('La fecha u hora del evento no existe en la zona horaria de este dispositivo.');
  }

  return parsed.toISOString();
}

export function validateEventDateRange(startsAt: string, endsAt: string): {
  startsAt: string | null;
  endsAt: string | null;
} {
  const start = parseLocalEventDateTime(startsAt);
  const end = parseLocalEventDateTime(endsAt);
  if (start && end && Date.parse(end) <= Date.parse(start)) {
    throw new Error('La fecha de finalización debe ser posterior al inicio.');
  }
  return { startsAt: start, endsAt: end };
}
