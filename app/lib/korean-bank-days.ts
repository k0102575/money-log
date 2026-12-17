// Korea Astronomy and Space Science Institute calendar data.
// 2026 also includes the May 1 and July 17 holidays restored that year.
// https://astro.kasi.re.kr/kor/life/post/calendarData?search_year=2026
// https://astro.kasi.re.kr/kor/life/post/calendarData?search_year=2027
// https://astro.kasi.re.kr/kor/life/post/calendarData?search_year=2028 (provisional)
const fixedHolidays = new Set([
  "01-01",
  "03-01",
  "05-01",
  "05-05",
  "06-06",
  "07-17",
  "08-15",
  "10-03",
  "10-09",
  "12-25",
]);
const additionalHolidays = new Set([
  "2026-02-16",
  "2026-02-17",
  "2026-02-18",
  "2026-03-02",
  "2026-05-24",
  "2026-05-25",
  "2026-06-03",
  "2026-08-17",
  "2026-09-24",
  "2026-09-25",
  "2026-09-26",
  "2026-10-05",
  "2027-02-06",
  "2027-02-07",
  "2027-02-08",
  "2027-02-09",
  "2027-05-03",
  "2027-05-13",
  "2027-07-19",
  "2027-08-16",
  "2027-09-14",
  "2027-09-15",
  "2027-09-16",
  "2027-10-04",
  "2027-10-11",
  "2027-12-27",
  "2028-01-26",
  "2028-01-27",
  "2028-01-28",
  "2028-04-12",
  "2028-05-02",
  "2028-10-02",
  "2028-10-04",
  "2028-10-05",
]);

export function nextKoreanBankDay(value: string) {
  const date = new Date(value);
  for (;;) {
    const day = date.getUTCDay();
    const iso = date.toISOString().slice(0, 10);
    if (
      day !== 0 &&
      day !== 6 &&
      !fixedHolidays.has(iso.slice(5)) &&
      !additionalHolidays.has(iso)
    )
      return iso;
    date.setUTCDate(date.getUTCDate() + 1);
  }
}
