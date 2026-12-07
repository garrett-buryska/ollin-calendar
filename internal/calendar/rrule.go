package calendar

import (
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
)

// RRuleFreq represents the RFC 5545 FREQ value.
type RRuleFreq string

const (
	FreqDaily   RRuleFreq = "DAILY"
	FreqWeekly  RRuleFreq = "WEEKLY"
	FreqMonthly RRuleFreq = "MONTHLY"
	FreqYearly  RRuleFreq = "YEARLY"
)

// ByDaySpec represents a single BYDAY entry such as MO, 2TU, or -1FR.
type ByDaySpec struct {
	Ordinal int // 0 means every matching weekday in the period
	Weekday time.Weekday
}

// ParsedRRule represents a validated RFC 5545 RRULE.
type ParsedRRule struct {
	Freq       RRuleFreq
	Interval   int
	Count      int
	Until      *time.Time
	ByDay      []ByDaySpec
	ByMonthDay []int
	ByMonth    []int
	Wkst       time.Weekday
	HasWkst    bool
}

var rruleWeekdays = map[string]time.Weekday{
	"SU": time.Sunday,
	"MO": time.Monday,
	"TU": time.Tuesday,
	"WE": time.Wednesday,
	"TH": time.Thursday,
	"FR": time.Friday,
	"SA": time.Saturday,
}

var weekdayToRRule = map[time.Weekday]string{
	time.Sunday:    "SU",
	time.Monday:    "MO",
	time.Tuesday:   "TU",
	time.Wednesday: "WE",
	time.Thursday:  "TH",
	time.Friday:    "FR",
	time.Saturday:  "SA",
}

// ParseRRule parses and validates an RFC 5545 RRULE string.
// An empty string returns a zero ParsedRRule and nil error.
func ParseRRule(raw string) (ParsedRRule, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ParsedRRule{}, nil
	}
	if strings.HasPrefix(strings.ToUpper(trimmed), "RRULE:") {
		trimmed = strings.TrimSpace(trimmed[6:])
	}
	if trimmed == "" {
		return ParsedRRule{}, fmt.Errorf("empty rrule")
	}

	out := ParsedRRule{
		Interval: 1,
		Wkst:     time.Monday,
	}
	seen := make(map[string]bool)

	for _, part := range strings.Split(trimmed, ";") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		eq := strings.IndexByte(part, '=')
		if eq <= 0 || eq == len(part)-1 {
			return ParsedRRule{}, fmt.Errorf("invalid rrule part %q", part)
		}
		key := strings.ToUpper(strings.TrimSpace(part[:eq]))
		val := strings.TrimSpace(part[eq+1:])
		if seen[key] {
			return ParsedRRule{}, fmt.Errorf("duplicate rrule key %q", key)
		}
		seen[key] = true

		switch key {
		case "FREQ":
			freq := RRuleFreq(strings.ToUpper(val))
			switch freq {
			case FreqDaily, FreqWeekly, FreqMonthly, FreqYearly:
				out.Freq = freq
			default:
				return ParsedRRule{}, fmt.Errorf("unsupported FREQ %q", val)
			}
		case "INTERVAL":
			n, err := strconv.Atoi(val)
			if err != nil || n < 1 {
				return ParsedRRule{}, fmt.Errorf("invalid INTERVAL %q", val)
			}
			out.Interval = n
		case "COUNT":
			n, err := strconv.Atoi(val)
			if err != nil || n < 1 {
				return ParsedRRule{}, fmt.Errorf("invalid COUNT %q", val)
			}
			out.Count = n
		case "UNTIL":
			t, err := parseRRuleUntil(val)
			if err != nil {
				return ParsedRRule{}, err
			}
			out.Until = &t
		case "BYDAY":
			specs, err := parseByDay(val)
			if err != nil {
				return ParsedRRule{}, err
			}
			out.ByDay = specs
		case "BYMONTHDAY":
			days, err := parseIntList(val, -31, 31, false)
			if err != nil {
				return ParsedRRule{}, fmt.Errorf("invalid BYMONTHDAY: %w", err)
			}
			out.ByMonthDay = days
		case "BYMONTH":
			months, err := parseIntList(val, 1, 12, false)
			if err != nil {
				return ParsedRRule{}, fmt.Errorf("invalid BYMONTH: %w", err)
			}
			out.ByMonth = months
		case "WKST":
			wd, ok := rruleWeekdays[strings.ToUpper(val)]
			if !ok {
				return ParsedRRule{}, fmt.Errorf("invalid WKST %q", val)
			}
			out.Wkst = wd
			out.HasWkst = true
		default:
			return ParsedRRule{}, fmt.Errorf("unsupported rrule key %q", key)
		}
	}

	if out.Freq == "" {
		return ParsedRRule{}, fmt.Errorf("rrule requires FREQ")
	}
	if out.Count > 0 && out.Until != nil {
		return ParsedRRule{}, fmt.Errorf("COUNT and UNTIL cannot both be set")
	}
	return out, nil
}

func parseRRuleUntil(val string) (time.Time, error) {
	upper := strings.ToUpper(val)
	if len(upper) == 8 {
		t, err := time.Parse("20060102", upper)
		if err != nil {
			return time.Time{}, fmt.Errorf("invalid UNTIL %q", val)
		}
		return time.Date(t.Year(), t.Month(), t.Day(), 23, 59, 59, 0, time.UTC), nil
	}
	if strings.HasSuffix(upper, "Z") {
		t, err := time.Parse("20060102T150405Z", upper)
		if err != nil {
			return time.Time{}, fmt.Errorf("invalid UNTIL %q", val)
		}
		return t.UTC(), nil
	}
	t, err := time.Parse("20060102T150405", upper)
	if err != nil {
		return time.Time{}, fmt.Errorf("invalid UNTIL %q", val)
	}
	return t.UTC(), nil
}

func parseByDay(val string) ([]ByDaySpec, error) {
	parts := strings.Split(val, ",")
	specs := make([]ByDaySpec, 0, len(parts))
	for _, p := range parts {
		p = strings.ToUpper(strings.TrimSpace(p))
		if len(p) < 2 {
			return nil, fmt.Errorf("invalid BYDAY %q", p)
		}
		dayCode := p[len(p)-2:]
		wd, ok := rruleWeekdays[dayCode]
		if !ok {
			return nil, fmt.Errorf("invalid BYDAY weekday %q", p)
		}
		ord := 0
		if len(p) > 2 {
			n, err := strconv.Atoi(p[:len(p)-2])
			if err != nil || n == 0 || n < -53 || n > 53 {
				return nil, fmt.Errorf("invalid BYDAY ordinal %q", p)
			}
			ord = n
		}
		specs = append(specs, ByDaySpec{Ordinal: ord, Weekday: wd})
	}
	return specs, nil
}

func parseIntList(val string, minVal, maxVal int, allowZero bool) ([]int, error) {
	parts := strings.Split(val, ",")
	out := make([]int, 0, len(parts))
	for _, p := range parts {
		n, err := strconv.Atoi(strings.TrimSpace(p))
		if err != nil || n < minVal || n > maxVal || (!allowZero && n == 0) {
			return nil, fmt.Errorf("value %q out of range", p)
		}
		out = append(out, n)
	}
	return out, nil
}

// String formats a ParsedRRule back to a canonical RFC 5545 RRULE string.
func (r ParsedRRule) String() string {
	if r.Freq == "" {
		return ""
	}
	parts := []string{"FREQ=" + string(r.Freq)}
	if r.Interval > 1 {
		parts = append(parts, fmt.Sprintf("INTERVAL=%d", r.Interval))
	}
	if len(r.ByMonth) > 0 {
		ms := make([]string, len(r.ByMonth))
		for i, m := range r.ByMonth {
			ms[i] = strconv.Itoa(m)
		}
		parts = append(parts, "BYMONTH="+strings.Join(ms, ","))
	}
	if len(r.ByMonthDay) > 0 {
		ds := make([]string, len(r.ByMonthDay))
		for i, d := range r.ByMonthDay {
			ds[i] = strconv.Itoa(d)
		}
		parts = append(parts, "BYMONTHDAY="+strings.Join(ds, ","))
	}
	if len(r.ByDay) > 0 {
		bs := make([]string, len(r.ByDay))
		for i, b := range r.ByDay {
			code := weekdayToRRule[b.Weekday]
			if b.Ordinal != 0 {
				bs[i] = strconv.Itoa(b.Ordinal) + code
			} else {
				bs[i] = code
			}
		}
		parts = append(parts, "BYDAY="+strings.Join(bs, ","))
	}
	if r.Count > 0 {
		parts = append(parts, fmt.Sprintf("COUNT=%d", r.Count))
	}
	if r.Until != nil {
		parts = append(parts, "UNTIL="+r.Until.UTC().Format("20060102T150405Z"))
	}
	if r.HasWkst && r.Wkst != time.Monday {
		parts = append(parts, "WKST="+weekdayToRRule[r.Wkst])
	}
	return strings.Join(parts, ";")
}

// TruncateBefore returns an RRULE string that stops strictly before the given timestamp.
func (r ParsedRRule) TruncateBefore(before time.Time) string {
	if r.Freq == "" {
		return ""
	}
	until := before.UTC().Add(-time.Second)
	truncated := r
	truncated.Count = 0
	truncated.Until = &until
	return truncated.String()
}

// ExpandOccurrences generates all occurrence start timestamps (in UTC) for a series
// starting at seriesStart within [rangeStart, rangeEnd] (including occurrences whose
// end = start + duration overlaps rangeStart).
func (r ParsedRRule) ExpandOccurrences(seriesStart time.Time, duration time.Duration, loc *time.Location, rangeStart, rangeEnd time.Time) []time.Time {
	if r.Freq == "" {
		return nil
	}
	if loc == nil {
		loc = time.UTC
	}
	base := seriesStart.In(loc)
	interval := r.Interval
	if interval < 1 {
		interval = 1
	}

	const maxExpandedOccurrences = 2000
	const maxSteps = 50000

	var out []time.Time
	totalCount := 0

	emit := func(occStart time.Time) (stop bool) {
		if occStart.Before(base) {
			return false
		}
		occUTC := occStart.UTC()
		if r.Until != nil && occUTC.After(*r.Until) {
			return true
		}
		totalCount++
		if r.Count > 0 && totalCount > r.Count {
			return true
		}
		if occUTC.After(rangeEnd) {
			return true
		}
		occEnd := occUTC.Add(duration)
		if !occEnd.Before(rangeStart) {
			out = append(out, occUTC)
			if len(out) >= maxExpandedOccurrences {
				return true
			}
		}
		return false
	}

	switch r.Freq {
	case FreqDaily:
		for step := 0; step < maxSteps; step++ {
			cand := base.AddDate(0, 0, step*interval)
			if len(r.ByDay) > 0 && !matchesByDaySimple(cand.Weekday(), r.ByDay) {
				continue
			}
			if emit(cand) {
				break
			}
		}

	case FreqWeekly:
		weekdays := make([]time.Weekday, 0, 7)
		if len(r.ByDay) > 0 {
			seen := map[time.Weekday]bool{}
			for _, b := range r.ByDay {
				if !seen[b.Weekday] {
					seen[b.Weekday] = true
					weekdays = append(weekdays, b.Weekday)
				}
			}
		} else {
			weekdays = append(weekdays, base.Weekday())
		}
		// Start of the week containing base, aligned to WKST.
		offsetFromWkst := (int(base.Weekday()) - int(r.Wkst) + 7) % 7
		weekStart := time.Date(base.Year(), base.Month(), base.Day()-offsetFromWkst, base.Hour(), base.Minute(), base.Second(), base.Nanosecond(), loc)

		// Sort weekdays in order relative to WKST.
		sort.Slice(weekdays, func(i, j int) bool {
			oi := (int(weekdays[i]) - int(r.Wkst) + 7) % 7
			oj := (int(weekdays[j]) - int(r.Wkst) + 7) % 7
			return oi < oj
		})

		done := false
		for step := 0; step < maxSteps && !done; step++ {
			curWeek := weekStart.AddDate(0, 0, step*interval*7)
			for _, wd := range weekdays {
				dayOffset := (int(wd) - int(r.Wkst) + 7) % 7
				cand := curWeek.AddDate(0, 0, dayOffset)
				if emit(cand) {
					done = true
					break
				}
			}
		}

	case FreqMonthly:
		done := false
		for step := 0; step < maxSteps && !done; step++ {
			cands := monthlyCandidates(base, step*interval, r.ByDay, r.ByMonthDay)
			for _, cand := range cands {
				if emit(cand) {
					done = true
					break
				}
			}
		}

	case FreqYearly:
		done := false
		for step := 0; step < maxSteps && !done; step++ {
			targetYear := base.Year() + step*interval
			cands := yearlyCandidates(base, targetYear, r.ByMonth, r.ByMonthDay, r.ByDay)
			for _, cand := range cands {
				if emit(cand) {
					done = true
					break
				}
			}
		}
	}

	return out
}

func matchesByDaySimple(wd time.Weekday, specs []ByDaySpec) bool {
	for _, s := range specs {
		if s.Weekday == wd {
			return true
		}
	}
	return false
}

func monthlyCandidates(base time.Time, monthOffset int, byDay []ByDaySpec, byMonthDay []int) []time.Time {
	year, month, day := base.Date()
	totalMonths := year*12 + int(month-1) + monthOffset
	targetYear := totalMonths / 12
	targetMonth := time.Month(totalMonths%12 + 1)
	return monthCandidatesForYearMonth(base, targetYear, targetMonth, day, byDay, byMonthDay)
}

func monthCandidatesForYearMonth(base time.Time, targetYear int, targetMonth time.Month, defaultDay int, byDay []ByDaySpec, byMonthDay []int) []time.Time {
	loc := base.Location()
	lastDay := time.Date(targetYear, targetMonth+1, 0, 0, 0, 0, 0, loc).Day()

	if len(byDay) > 0 {
		var days []int
		seen := map[int]bool{}
		for _, spec := range byDay {
			matching := weekdaysInMonth(targetYear, targetMonth, spec.Weekday, loc)
			if spec.Ordinal == 0 {
				for _, d := range matching {
					if !seen[d] {
						seen[d] = true
						days = append(days, d)
					}
				}
			} else if spec.Ordinal > 0 && spec.Ordinal <= len(matching) {
				d := matching[spec.Ordinal-1]
				if !seen[d] {
					seen[d] = true
					days = append(days, d)
				}
			} else if spec.Ordinal < 0 && -spec.Ordinal <= len(matching) {
				d := matching[len(matching)+spec.Ordinal]
				if !seen[d] {
					seen[d] = true
					days = append(days, d)
				}
			}
		}
		return materializeMonthDays(targetYear, targetMonth, days, base)
	}

	if len(byMonthDay) > 0 {
		var days []int
		seen := map[int]bool{}
		for _, md := range byMonthDay {
			d := md
			if md < 0 {
				d = lastDay + 1 + md
			}
			if d >= 1 && d <= lastDay && !seen[d] {
				seen[d] = true
				days = append(days, d)
			}
		}
		return materializeMonthDays(targetYear, targetMonth, days, base)
	}

	d := defaultDay
	if d > lastDay {
		d = lastDay
	}
	return []time.Time{time.Date(targetYear, targetMonth, d, base.Hour(), base.Minute(), base.Second(), base.Nanosecond(), loc)}
}

func materializeMonthDays(year int, month time.Month, days []int, base time.Time) []time.Time {
	sort.Ints(days)
	out := make([]time.Time, len(days))
	for i, d := range days {
		out[i] = time.Date(year, month, d, base.Hour(), base.Minute(), base.Second(), base.Nanosecond(), base.Location())
	}
	return out
}

func weekdaysInMonth(year int, month time.Month, wd time.Weekday, loc *time.Location) []int {
	lastDay := time.Date(year, month+1, 0, 0, 0, 0, 0, loc).Day()
	var days []int
	for d := 1; d <= lastDay; d++ {
		if time.Date(year, month, d, 0, 0, 0, 0, loc).Weekday() == wd {
			days = append(days, d)
		}
	}
	return days
}

func yearlyCandidates(base time.Time, targetYear int, byMonth []int, byMonthDay []int, byDay []ByDaySpec) []time.Time {
	months := byMonth
	if len(months) == 0 {
		months = []int{int(base.Month())}
	}
	sortedMonths := append([]int(nil), months...)
	sort.Ints(sortedMonths)

	var out []time.Time
	for _, m := range sortedMonths {
		out = append(out, monthCandidatesForYearMonth(base, targetYear, time.Month(m), base.Day(), byDay, byMonthDay)...)
	}
	return out
}
