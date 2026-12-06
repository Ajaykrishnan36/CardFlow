package records

import "net/http"

// Paging for lists that aren't record lists (D-194): approvals, price-book entries, customer
// health, business cards… The client asks for ?limit=&offset= and gets the total back, so a
// long list is shown page by page instead of all at once. Without them a page of `def` rows
// comes back.
func pageParams(r *http.Request, def, max int) (limit, offset int) {
	return queryInt(r, "limit", def, 1, max), queryInt(r, "offset", 0, 0, 1_000_000)
}

// pageSlice cuts one page out of an already filtered list.
func pageSlice[T any](list []T, limit, offset int) []T {
	if offset >= len(list) {
		return []T{}
	}
	end := offset + limit
	if end > len(list) {
		end = len(list)
	}
	return list[offset:end]
}
