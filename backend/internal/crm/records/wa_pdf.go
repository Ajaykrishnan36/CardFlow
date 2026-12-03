package records

import (
	"bytes"
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
)

// quotePDF makes a plain one- or two-page PDF of a quote for sending on WhatsApp (D-186):
// the business, the customer, each line, the totals. Standard PDF fonts only cover Latin
// text, so the rupee sign is written "Rs." and other characters are left out.
func (h *Handler) quotePDF(ctx context.Context, ws uuid.UUID, q *Row, lang ...string) (pdf []byte, name, caption string, err error) {
	lines, err := h.storedLines(ctx, h.store.Pool, ws, "quotes", q.uuid())
	if err != nil {
		return nil, "", "", err
	}
	b, _ := businessOf(ctx, h.store.Pool, ws)
	customer := ""
	if q.has("accountId") {
		customer = h.labelOf(ctx, h.store.Pool, ws, "accounts", q.text("accountId"))
	}
	if q.has("contactId") {
		customer = joinNonEmpty(", ", h.labelOf(ctx, h.store.Pool, ws, "contacts", q.text("contactId")), customer)
	}
	cur := firstNonEmpty(lines.Currency, "INR")
	money := func(c Cents) string {
		if cur == "INR" {
			return "Rs. " + inrGroup(c)
		}
		return cur + " " + c.String()
	}
	date := firstNonEmpty(q.text("quoteDate"), time.Now().In(ist).Format("2006-01-02"))
	out := []pdfLine{{b.name, 18, true}, {"Quotation " + q.Code, 14, true}, {q.Title, 11, false}, {"", 8, false},
		{"Date: " + date, 10, false}}
	if v := q.text("validUntil"); v != "" {
		out = append(out, pdfLine{"Valid until: " + v, 10, false})
	}
	if customer != "" {
		out = append(out, pdfLine{"For: " + customer, 10, false})
	}
	out = append(out, pdfLine{"", 8, false}, pdfLine{"Items", 12, true})
	for i, l := range lines.Lines {
		if l.BundleOf != nil {
			continue
		}
		qty := strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%.3f", l.Quantity), "0"), ".")
		out = append(out, pdfLine{fmt.Sprintf("%d. %s", i+1, l.Name), 10, false},
			pdfLine{fmt.Sprintf("     %s x %s   =   %s", qty, money(l.UnitPrice), money(l.Total)), 10, false})
	}
	out = append(out, pdfLine{"", 8, false}, pdfLine{"Subtotal: " + money(lines.Subtotal), 10, false})
	if lines.Discount > 0 {
		out = append(out, pdfLine{"Discount: - " + money(lines.Discount), 10, false})
	}
	if lines.Tax > 0 {
		out = append(out, pdfLine{"Tax: " + money(lines.Tax), 10, false})
	}
	total := lines.Total + lines.Tax
	if q.num("total") > 0 {
		total = Cents(int64(q.num("total")*100 + 0.5))
	}
	out = append(out, pdfLine{"Total: " + money(total), 13, true})
	if t := q.text("terms"); t != "" {
		out = append(out, pdfLine{"", 8, false}, pdfLine{"Terms", 11, true})
		for _, ln := range strings.Split(t, "\n") {
			out = append(out, pdfLine{ln, 9, false})
		}
	}
	name = strings.NewReplacer("/", "-", " ", "-").Replace(firstNonEmpty(q.Code, "quote")) + ".pdf"
	caption = fmt.Sprintf("Quotation %s from %s — total %s", q.Code, b.name, money(total))
	if len(lang) > 0 && lang[0] == "ta" {
		caption = fmt.Sprintf(tamil["quote"], b.name, q.Code, money(total))
	}
	return simplePDF(out), name, caption, nil
}

type pdfLine struct {
	text string
	size float64
	bold bool
}

func pdfText(s string) string {
	s = strings.ReplaceAll(s, "₹", "Rs.")
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '(' || r == ')' || r == '\\':
			b.WriteRune('\\')
			b.WriteRune(r)
		case r == '–' || r == '—':
			b.WriteRune('-')
		case r >= 32 && r < 127:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// simplePDF lays out lines on A4 pages with the standard Helvetica fonts.
func simplePDF(lines []pdfLine) []byte {
	const top, bottom, left = 800.0, 60.0, 56.0
	pages := [][]string{}
	var cur []string
	y := top
	for _, l := range lines {
		step := l.size * 1.5
		if y-step < bottom {
			pages, cur, y = append(pages, cur), nil, top
		}
		y -= step
		font := "F1"
		if l.bold {
			font = "F2"
		}
		// Long lines wrap at about 90 characters.
		text := pdfText(l.text)
		for len(text) > 95 {
			cut := strings.LastIndex(text[:95], " ")
			if cut < 20 {
				cut = 95
			}
			cur = append(cur, fmt.Sprintf("BT /%s %.0f Tf %.1f %.1f Td (%s) Tj ET", font, l.size, left, y, text[:cut]))
			text = strings.TrimLeft(text[cut:], " ")
			y -= step
		}
		cur = append(cur, fmt.Sprintf("BT /%s %.0f Tf %.1f %.1f Td (%s) Tj ET", font, l.size, left, y, text))
	}
	pages = append(pages, cur)
	var buf bytes.Buffer
	offsets := []int{}
	obj := func(body string) {
		offsets = append(offsets, buf.Len())
		fmt.Fprintf(&buf, "%d 0 obj\n%s\nendobj\n", len(offsets), body)
	}
	buf.WriteString("%PDF-1.4\n")
	n := len(pages)
	// 1 catalog, 2 pages, 3-4 fonts, then a page and its content for each page.
	obj("<< /Type /Catalog /Pages 2 0 R >>")
	kids := []string{}
	for i := 0; i < n; i++ {
		kids = append(kids, fmt.Sprintf("%d 0 R", 5+2*i))
	}
	obj(fmt.Sprintf("<< /Type /Pages /Kids [%s] /Count %d >>", strings.Join(kids, " "), n))
	obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")
	obj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")
	for i, p := range pages {
		obj(fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents %d 0 R >>", 6+2*i))
		content := strings.Join(p, "\n")
		obj(fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(content), content))
	}
	xref := buf.Len()
	fmt.Fprintf(&buf, "xref\n0 %d\n0000000000 65535 f \n", len(offsets)+1)
	for _, o := range offsets {
		fmt.Fprintf(&buf, "%010d 00000 n \n", o)
	}
	fmt.Fprintf(&buf, "trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", len(offsets)+1, xref)
	return buf.Bytes()
}

// inrGroup writes rupees the Indian way: 1,25,000.00.
func inrGroup(c Cents) string {
	neg := c < 0
	if neg {
		c = -c
	}
	whole, paise := int64(c)/100, int64(c)%100
	d := fmt.Sprint(whole)
	out := ""
	if len(d) > 3 {
		out = "," + d[len(d)-3:]
		d = d[:len(d)-3]
		for len(d) > 2 {
			out = "," + d[len(d)-2:] + out
			d = d[:len(d)-2]
		}
		out = d + out
	} else {
		out = d
	}
	if neg {
		out = "-" + out
	}
	return fmt.Sprintf("%s.%02d", out, paise)
}
