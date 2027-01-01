const DAY_MS = 86_400_000;

const calendarDay = (time: number) => {
	const date = new Date(time);
	return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
};

/** The calendar days since `time` in words, such as "today" or "3 days ago". */
export function relativeDay(time: number, locale: string) {
	const days = (calendarDay(Date.now()) - calendarDay(time)) / DAY_MS;
	return new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(-days, 'day');
}
