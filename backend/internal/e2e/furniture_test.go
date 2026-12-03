package e2e

import (
	"fmt"
	"strings"
	"testing"
)

// Furniture showroom, phase 1 (D-190): the pack switches on for a Furniture business, its
// category tree, product numbers, variants, the shop's roles and the no-delete rule.
func TestFurnitureSetup(t *testing.T) {
	boss := signIn(t, freshPhone(), "Shop Owner")
	made := call(t, "POST", crmAPI+"/businesses", boss, map[string]any{"name": "Teak House", "industry": "Retail", "businessType": "Furniture"})
	want(t, made, 201, "create the furniture shop")
	ws := made.str("business", "code")
	base := crmAPI + "/w/" + ws
	other := newBusiness(t, boss, "Plain Shop")

	// Only a furniture shop gets the furniture fields.
	if m := call(t, "GET", base+"/crm/meta/catalog_items", boss, nil); !strings.Contains(m.Raw, `"warrantyFrameMonths"`) || !strings.Contains(m.Raw, `"floorPrice"`) {
		t.Fatalf("furniture fields on products: %s", truncate(m.Raw, 200))
	}
	if m := call(t, "GET", crmAPI+"/w/"+other+"/crm/meta/catalog_items", boss, nil); strings.Contains(m.Raw, `"warrantyFrameMonths"`) {
		t.Fatal("another trade doesn't get them")
	}

	// The category tree is there from the start, three levels deep.
	cats := call(t, "GET", base+"/crm/product_categories?limit=200", boss, nil)
	want(t, cats, 200, "categories")
	if n := len(cats.list("data")); n < 40 || !strings.Contains(cats.Raw, "Living room › Sofas › L-shape") {
		t.Fatalf("default tree (%d): %s", n, truncate(cats.Raw, 200))
	}
	var lshape string
	for _, c := range cats.list("data") {
		if x := c.(map[string]any); x["values"].(map[string]any)["path"] == "Living room › Sofas › L-shape" {
			lshape = x["id"].(string)
		}
	}
	mustRefuse(t, "a fourth level", call(t, "POST", base+"/crm/product_categories", boss, map[string]any{"values": map[string]any{"name": "Too deep", "parentId": lshape}}), "parentId")

	// A product: margin and inches worked out; floor price and MRP checked.
	mustRefuse(t, "floor above price", call(t, "POST", base+"/crm/catalog_items", boss, map[string]any{"values": map[string]any{"name": "Bad", "unitPrice": 100, "floorPrice": 200}}), "floorPrice")
	bed := create(t, boss, ws, "catalog_items", map[string]any{"name": "Hydra Storage Bed", "sku": "BED-HYD", "unitPrice": 30000, "cost": 20000, "mrp": 36000, "floorPrice": 27000,
		"lengthCm": 203, "widthCm": 157, "heightCm": 102, "categoryId": lshape, "warrantyFrameMonths": 60, "warrantyMechanismMonths": 12, "primaryMaterial": "sheesham", "barcode": "8901234500011"})
	p := get(t, boss, ws, "catalog_items", bed)
	if num2(p["margin"]) != 10000 || num2(p["marginPct"]) != 33.33 || p["dimensionsInches"] != "79.9 × 61.8 × 40.2 in" {
		t.Fatalf("margin and inches: %v %v %v", p["margin"], p["marginPct"], p["dimensionsInches"])
	}
	mustRefuse(t, "barcode used twice", call(t, "POST", base+"/crm/catalog_items", boss, map[string]any{"values": map[string]any{"name": "Dup", "unitPrice": 10, "barcode": "8901234500011"}}), "barcode")

	// Variants: 2 sizes × 2 finishes, King costs ₹5,000 more; running it again adds nothing.
	v := call(t, "POST", base+"/catalog_items/"+bed+"/variants", boss, map[string]any{"sizes": []string{"Queen", "King"}, "colours": []string{"Walnut", "Honey"}, "extra": map[string]float64{"King": 5000}})
	want(t, v, 201, "build variants")
	if num2(v.at("created")) != 4 {
		t.Fatalf("4 variants: %s", v.Raw)
	}
	if again := call(t, "POST", base+"/catalog_items/"+bed+"/variants", boss, map[string]any{"sizes": []string{"Queen", "King"}, "colours": []string{"Walnut", "Honey"}}); num2(again.at("created")) != 0 {
		t.Fatalf("no doubles: %s", again.Raw)
	}
	items := call(t, "GET", base+"/crm/catalog_items?limit=50&q=King", boss, nil).Raw
	if !strings.Contains(items, "BED-HYD-KING-WALN") || !strings.Contains(items, "35000") {
		t.Fatalf("King variant at ₹35,000 with its own SKU: %s", truncate(items, 300))
	}

	// The shop's team: sales and delivery never see cost or margin; the accountant does.
	member := func(name, role string) string {
		phone := freshPhone()
		want(t, call(t, "POST", base+"/admin/members", boss, map[string]any{"displayName": name, "email": fmt.Sprintf("%s-%s@example.com", strings.ToLower(strings.ReplaceAll(name, " ", "")), strings.ToLower(ws)),
			"phone": phone, "roleKey": role, "method": "invite", "userType": "team_member"}), 201, "invite "+name)
		in := signInAt(t, phone, ws)
		want(t, in, 200, name+" signs in")
		return in.str("token")
	}
	sales := member("Sales One", "SALES_EXEC")
	delivery := member("Driver Raju", "DELIVERY")
	acct := member("CA Office", "ACCOUNTANT")
	member("Service Mani", "SERVICE_EXEC")
	for who, tok := range map[string]string{"sales": sales, "delivery": delivery} {
		r := call(t, "GET", base+"/crm/catalog_items/"+bed, tok, nil)
		want(t, r, 200, who+" opens the product")
		if strings.Contains(r.Raw, `"cost"`) || strings.Contains(r.Raw, `"margin"`) || strings.Contains(r.Raw, `"floorPrice"`) {
			t.Fatalf("%s sees no cost, margin or floor price: %s", who, truncate(r.Raw, 300))
		}
	}
	if r := call(t, "GET", base+"/crm/catalog_items/"+bed, acct, nil); !strings.Contains(r.Raw, `"cost"`) {
		t.Fatal("the accountant sees cost")
	}
	if r := edit(t, sales, ws, "catalog_items", bed, map[string]any{"unitPrice": 1}); r.Status == 200 {
		t.Fatal("sales can't change a product's price")
	}
	if r := call(t, "GET", base+"/crm/quotes", delivery, nil); r.Status == 200 {
		t.Fatal("delivery can't see quotes")
	}
	if r := call(t, "POST", base+"/crm/invoices", acct, map[string]any{"values": map[string]any{"name": "x"}}); r.Status < 400 {
		t.Fatal("the accountant changes nothing")
	}

	// A product on a quote can't be deleted, only discontinued.
	acc := create(t, boss, ws, "accounts", map[string]any{"name": "Kumar Home"})
	q := create(t, boss, ws, "quotes", map[string]any{"name": "Bedroom", "accountId": acc, "status": "draft"})
	want(t, call(t, "PUT", base+"/quotes/"+q+"/lines", boss, map[string]any{"lines": []any{map[string]any{"itemId": bed, "quantity": 1}}}), 200, "quote it")
	if r := call(t, "DELETE", base+"/crm/catalog_items/"+bed, boss, nil); r.Status != 422 || !strings.Contains(r.Raw, "product_in_use") {
		t.Fatalf("quoted product can't be deleted: %d %s", r.Status, truncate(r.Raw, 200))
	}
	want(t, edit(t, boss, ws, "catalog_items", bed, map[string]any{"status": "inactive"}), 200, "discontinue")
}
