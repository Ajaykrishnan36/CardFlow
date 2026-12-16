package e2e

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"
	"time"
)

// numbersHeader is what the app sends back from the popup (D-205).
func numbersHeader(answers ...map[string]string) map[string]string {
	b, _ := json.Marshal(answers)
	return map[string]string{"X-Unit-Numbers": url.QueryEscape(string(b))}
}

// billInvoice moves a draft invoice to "sent", optionally answering the numbers popup.
func billInvoice(t *testing.T, token, ws, id string, headers map[string]string) resp {
	t.Helper()
	cur := call(t, "GET", crmAPI+"/w/"+ws+"/crm/invoices/"+id, token, nil)
	want(t, cur, 200, "open the invoice")
	return callH(t, "PATCH", crmAPI+"/w/"+ws+"/crm/invoices/"+id, token,
		map[string]any{"values": map[string]any{"status": "sent"}, "expectedVersion": cur.at("record", "version")}, headers)
}

// A dealer can't bill a vehicle without its chassis and engine number and the date its RC
// is expected; billing makes the customer's vehicle, opens its registration and gives the
// biller a task for that day; the vehicle shows on "RC pending" until its number is entered
// on the vehicle, which closes the registration and the task. Accessories ask nothing.
func TestVehicleInvoiceAsksForNumbersAndTracksTheRC(t *testing.T) {
	boss := signIn(t, freshPhone(), "Numbers Owner")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Numbers Hero Motors", "industry": "Automotive", "businessType": "Bike"})
	want(t, made, 201, "create the dealer")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws
	rcDay := time.Now().AddDate(0, 0, 21).Format("2006-01-02")

	bike := create(t, boss, ws, "catalog_items", map[string]any{"name": "Hero Glamour 125", "unitPrice": 86000, "taxRate": 28, "freeServices": 4})
	helmet := create(t, boss, ws, "catalog_items", map[string]any{"name": "ISI Helmet", "unitPrice": 1200, "taxRate": 18})
	contact := create(t, boss, ws, "contacts", map[string]any{"firstName": "Kavin", "lastName": "Raj", "mobile": "9000066001"})

	// Only a helmet: billing asks nothing.
	acc := create(t, boss, ws, "invoices", map[string]any{"contactId": contact, "status": "draft"})
	want(t, call(t, "PUT", base+"/invoices/"+acc+"/lines", boss, map[string]any{"lines": []any{map[string]any{"itemId": helmet, "quantity": 1}}}), 200, "helmet line")
	want(t, billInvoice(t, boss, ws, acc, nil), 200, "an accessory bills without numbers")

	// A bike: billing asks for its numbers.
	inv := create(t, boss, ws, "invoices", map[string]any{"contactId": contact, "status": "draft"})
	want(t, call(t, "PUT", base+"/invoices/"+inv+"/lines", boss, map[string]any{"lines": []any{
		map[string]any{"itemId": bike, "quantity": 1}, map[string]any{"itemId": helmet, "quantity": 1}}}), 200, "bike + helmet")
	r := billInvoice(t, boss, ws, inv, nil)
	want(t, r, 422, "a bike can't be billed without its numbers")
	if r.str("code") != "unit_numbers_needed" {
		t.Fatalf("the refusal says what it needs: %s", truncate(r.Raw, 400))
	}
	units := r.list("details", "units")
	if len(units) != 1 || units[0].(map[string]any)["kind"] != "vehicle" || units[0].(map[string]any)["item"] != "Hero Glamour 125" {
		t.Fatalf("one vehicle to ask about, not the helmet: %s", truncate(r.Raw, 500))
	}
	if get(t, boss, ws, "invoices", inv)["status"] != "draft" {
		t.Fatal("the invoice stays a draft until the numbers are given")
	}

	// Wrong answers come back field by field.
	r = billInvoice(t, boss, ws, inv, numbersHeader(map[string]string{"key": "u1", "chassis": "AB1", "engine": "", "rcDueDate": "2020-01-01"}))
	want(t, r, 422, "bad numbers")
	fe, _ := r.at("fieldErrors").(map[string]any)
	if fe["u1.chassis"] == nil || fe["u1.engine"] == nil || fe["u1.rcDueDate"] == nil {
		t.Fatalf("each wrong answer is pointed at: %s", truncate(r.Raw, 400))
	}

	// Right answers: billed, and everything that follows is made.
	r = billInvoice(t, boss, ws, inv, numbersHeader(map[string]string{"key": "u1", "chassis": "mblha w12 xtgf00077", "engine": "ha11ejtgf00077", "rcDueDate": rcDay}))
	want(t, r, 200, "billed with its numbers")
	iv := get(t, boss, ws, "invoices", inv)
	if iv["status"] != "sent" || !strings.Contains(iv["unitNumbers"].(string), "Chassis MBLHAW12XTGF00077 · Engine HA11EJTGF00077") {
		t.Fatalf("the invoice keeps the numbers for printing: %v / %v", iv["status"], iv["unitNumbers"])
	}
	assets := call(t, "GET", base+"/crm/assets?pageSize=10", boss, nil)
	if len(assets.list("data")) != 1 {
		t.Fatalf("one vehicle for the customer: %s", truncate(assets.Raw, 400))
	}
	a := assets.list("data")[0].(map[string]any)
	av := a["values"].(map[string]any)
	assetID := a["id"].(string)
	if av["vin"] != "MBLHAW12XTGF00077" || av["engineNumber"] != "HA11EJTGF00077" || av["contactId"] != contact || av["rcDueDate"] != rcDay || av["invoiceId"] != inv {
		t.Fatalf("the vehicle carries its numbers: %v", av)
	}
	regs := call(t, "GET", base+"/crm/vehicle_registrations?pageSize=10", boss, nil).list("data")
	if len(regs) != 1 || regs[0].(map[string]any)["values"].(map[string]any)["rcDueDate"] != rcDay {
		t.Fatalf("the registration opens with the RC date: %v", regs)
	}
	var task map[string]any
	for _, x := range call(t, "GET", base+"/crm/tasks?pageSize=50", boss, nil).list("data") {
		v := x.(map[string]any)["values"].(map[string]any)
		if strings.HasPrefix(v["name"].(string), "Get the RC") {
			task = v
		}
	}
	if task == nil || task["dueDate"] != rcDay || task["assetId"] != assetID || task["status"] != "not_started" {
		t.Fatalf("the biller gets a task for the RC day: %v", task)
	}
	pend := call(t, "GET", base+"/rc-pending", boss, nil)
	want(t, pend, 200, "RC pending")
	if pend.at("count").(float64) != 1 || pend.list("items")[0].(map[string]any)["assetId"] != assetID {
		t.Fatalf("the vehicle is on RC pending: %s", truncate(pend.Raw, 400))
	}

	// The same chassis can't be sold twice.
	inv2 := create(t, boss, ws, "invoices", map[string]any{"contactId": contact, "status": "draft"})
	want(t, call(t, "PUT", base+"/invoices/"+inv2+"/lines", boss, map[string]any{"lines": []any{map[string]any{"itemId": bike, "quantity": 1}}}), 200, "second bike")
	r = billInvoice(t, boss, ws, inv2, numbersHeader(map[string]string{"key": "u1", "chassis": "MBLHAW12XTGF00077", "engine": "HA11EJTGF00099", "rcDueDate": rcDay}))
	want(t, r, 422, "a chassis already sold")

	// The RC number on the vehicle closes it all.
	want(t, edit(t, boss, ws, "assets", assetID, map[string]any{"registrationNumber": "tn 37 ab 1234"}), 200, "enter the RC number")
	rv := call(t, "GET", base+"/crm/vehicle_registrations?pageSize=10", boss, nil).list("data")[0].(map[string]any)["values"].(map[string]any)
	if rv["status"] != "rc_issued" || rv["registrationNumber"] != "TN 37 AB 1234" {
		t.Fatalf("the registration moves to RC issued: %v", rv)
	}
	for _, x := range call(t, "GET", base+"/crm/tasks?pageSize=50", boss, nil).list("data") {
		v := x.(map[string]any)["values"].(map[string]any)
		if strings.HasPrefix(v["name"].(string), "Get the RC") && v["status"] != "completed" {
			t.Fatalf("the RC task is done: %v", v)
		}
	}
	if n := call(t, "GET", base+"/rc-pending", boss, nil).at("count").(float64); n != 0 {
		t.Fatalf("nothing pending once the RC is in: %v", n)
	}
}

// A mobile shop can't bill a phone without both IMEI numbers (15 digits each, different,
// not sold before); billing makes the customer's phone with a year's warranty.
func TestPhoneInvoiceAsksForBothIMEIs(t *testing.T) {
	boss := signIn(t, freshPhone(), "IMEI Owner")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Numbers Mobiles", "industry": "Retail", "businessType": "Mobile shop"})
	want(t, made, 201, "create the shop")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws

	phone := create(t, boss, ws, "catalog_items", map[string]any{"name": "Samsung Galaxy A55", "unitPrice": 39999, "taxRate": 18})
	glass := create(t, boss, ws, "catalog_items", map[string]any{"name": "Tempered glass", "unitPrice": 299, "taxRate": 18})
	contact := create(t, boss, ws, "contacts", map[string]any{"firstName": "Divya", "lastName": "S", "mobile": "9000066002"})

	inv := create(t, boss, ws, "invoices", map[string]any{"contactId": contact, "status": "draft"})
	want(t, call(t, "PUT", base+"/invoices/"+inv+"/lines", boss, map[string]any{"lines": []any{
		map[string]any{"itemId": phone, "quantity": 2}, map[string]any{"itemId": glass, "quantity": 2}}}), 200, "two phones and glass")
	r := billInvoice(t, boss, ws, inv, nil)
	want(t, r, 422, "phones need IMEIs")
	units := r.list("details", "units")
	if len(units) != 2 || units[0].(map[string]any)["kind"] != "phone" {
		t.Fatalf("one set per phone sold, none for the glass: %s", truncate(r.Raw, 500))
	}

	// Short, repeated: refused field by field.
	r = billInvoice(t, boss, ws, inv, numbersHeader(
		map[string]string{"key": "u1", "imei1": "35123456789012", "imei2": "351234567890128"},
		map[string]string{"key": "u2", "imei1": "351234567890128", "imei2": ""}))
	want(t, r, 422, "bad IMEIs")
	fe, _ := r.at("fieldErrors").(map[string]any)
	if fe["u1.imei1"] == nil || fe["u2.imei1"] == nil || fe["u2.imei2"] == nil || fe["u1.imei2"] != nil {
		t.Fatalf("short, repeated and missing IMEIs are each pointed at: %s", truncate(r.Raw, 500))
	}

	r = billInvoice(t, boss, ws, inv, numbersHeader(
		map[string]string{"key": "u1", "imei1": "351234567890121", "imei2": "351234567890139"},
		map[string]string{"key": "u2", "imei1": "351234567890147", "imei2": "351234567890154"}))
	want(t, r, 200, "billed with both IMEIs of each phone")
	if !strings.Contains(get(t, boss, ws, "invoices", inv)["unitNumbers"].(string), "IMEI 1 351234567890147 · IMEI 2 351234567890154") {
		t.Fatal("the invoice keeps the IMEIs for printing")
	}
	assets := call(t, "GET", base+"/crm/assets?pageSize=10", boss, nil).list("data")
	if len(assets) != 2 {
		t.Fatalf("one phone record per phone sold: %d", len(assets))
	}
	for _, x := range assets {
		v := x.(map[string]any)["values"].(map[string]any)
		if v["imei1"] == nil || v["imei2"] == nil || v["warrantyEnd"] == nil || v["contactId"] != contact {
			t.Fatalf("each phone carries its IMEIs and warranty: %v", v)
		}
	}
	if n := call(t, "GET", base+"/rc-pending", boss, nil).at("count").(float64); n != 0 {
		t.Fatal("phones have no RC")
	}
}
