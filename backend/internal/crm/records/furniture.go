package records

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"

	"cardflow-backend/internal/crm/access"
	"cardflow-backend/internal/crm/platform"
	"cardflow-backend/internal/crm/shared"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The furniture showroom pack (D-190, furniture spec §3): every item once, with its size,
// materials, construction, packing, prices and warranty per part; a three-level category tree;
// variants built from size × colour × material × fabric; cost, floor price and margin for the
// owner only.

const sourceFurniture = "furniture"

func fo(f ObjectField) ObjectField { f.Only = "furniture"; return f }

func furnitureObjects() []ObjectDefinition {
	return []ObjectDefinition{
		{Key: "product_categories", Module: "furniture", Singular: "Category", Plural: "Categories", Icon: "folder-tree", Prefix: "CTG",
			Description: "The category tree, up to three levels: Living room › Sofas › L-shape.",
			ObjectBody: ObjectBody{NameLabel: "Category", StatusLabel: "Status", Statuses: []StatusOption{st("active", "In use", "success"), st("inactive", "Not used", "neutral")},
				Fields: []ObjectField{ofLookup("parentId", "Parent category", "product_categories"), of("level", "Level", "number"), of("path", "Full path", "text"), of("sortOrder", "Order", "number")}}},
	}
}

func furnitureUpgrades() map[string]objectUpgrade {
	materials := opts("sheesham", "Sheesham", "teak", "Teak", "mango", "Mango wood", "engineered", "Engineered wood", "mdf", "MDF", "plywood", "Plywood", "metal", "Metal", "glass", "Glass", "rattan", "Rattan", "other", "Other")
	return map[string]objectUpgrade{"catalog_items": {fields: []ObjectField{
		fo(of("brand", "Brand", "text")), fo(of("modelNumber", "Model number", "text")), fo(ofLookup("categoryId", "Category", "product_categories")),
		fo(ofSelect("productType", "Product type", opts("stock", "Stock item", "made_to_order", "Made to order", "service", "Service", "combo", "Combo"))),
		fo(of("collection", "Collection / range", "text")), fo(of("customisable", "Can be customised (size, fabric, finish)", "boolean")),
		fo(of("lengthCm", "Length (cm)", "number")), fo(of("widthCm", "Width (cm)", "number")), fo(of("heightCm", "Height (cm)", "number")),
		fo(of("dimensionsInches", "Size in inches (L × W × H)", "text")), fo(of("seatHeightCm", "Seat height (cm)", "number")), fo(of("weightKg", "Weight (kg)", "number")),
		fo(of("seats", "Seats", "number")), fo(ofSelect("bedSize", "Bed size", opts("single", "Single", "double", "Double", "queen", "Queen", "king", "King"))),
		fo(ofSelect("primaryMaterial", "Main material", materials)),
		fo(ofSelect("finish", "Finish", opts("natural", "Natural", "walnut", "Walnut", "honey", "Honey", "white", "White", "matte", "Matte", "gloss", "Gloss", "other", "Other"))),
		fo(ofSelect("upholstery", "Upholstery", opts("none", "None", "fabric", "Fabric", "leatherette", "Leatherette", "leather", "Genuine leather", "velvet", "Velvet"))),
		fo(of("fabricCode", "Fabric code", "text")), fo(of("foamDensity", "Foam density", "text")), fo(of("colourOptions", "Colours available", "text")),
		fo(ofSelect("storageType", "Storage", opts("none", "None", "hydraulic", "Hydraulic", "box", "Box", "drawers", "Drawers"))), fo(of("drawers", "Drawers / shelves", "number")),
		fo(of("loadCapacityKg", "Load capacity (kg)", "number")), fo(of("assemblyRequired", "Needs assembly", "boolean")), fo(of("assemblyMinutes", "Assembly time (minutes)", "number")),
		fo(of("boxes", "Boxes", "number")), fo(of("fragile", "Fragile", "boolean")), fo(of("needsTwoPeople", "Needs 2 people to carry", "boolean")),
		fo(of("floorCarryCharge", "Floor-carry charge applies", "boolean")), fo(of("deliveryLeadDays", "Delivery time (days)", "number")),
		fo(of("mrp", "MRP", "currency")), fo(of("floorPrice", "Floor price (lowest without approval)", "currency")), fo(of("margin", "Margin", "currency")), fo(of("marginPct", "Margin %", "percent")),
		fo(of("hsnCode", "HSN code", "text")),
		fo(of("warrantyFrameMonths", "Warranty: frame (months)", "number")), fo(of("warrantyMechanismMonths", "Warranty: mechanism (months)", "number")),
		fo(of("warrantyFabricMonths", "Warranty: fabric (months)", "number")), fo(of("warrantyPolishMonths", "Warranty: polish (months)", "number")), fo(of("warrantyTerms", "Warranty terms", "textarea")),
		fo(of("onDisplay", "On display in the showroom", "boolean")), fo(of("displayZone", "Display location", "text")),
		fo(ofLookup("parentProductId", "Variant of", "catalog_items")), fo(of("variantSize", "Variant: size", "text")), fo(of("variantColour", "Variant: colour", "text")),
		fo(of("variantMaterial", "Variant: material", "text")), fo(of("variantFabric", "Variant: fabric", "text")), fo(of("barcode", "Barcode", "text")),
		fo(of("careInstructions", "Care instructions", "textarea")), fo(of("shortDescription", "Short description (for WhatsApp)", "textarea")),
	}}}
}

func (h *Handler) furnitureTrade(ctx context.Context, q querier, ws uuid.UUID) bool {
	mods, err := access.WorkspaceModules(ctx, q, ws)
	return err == nil && mods["furniture"] && !workspaceIsPlatform(ctx, q, ws)
}

var barcodeRe = regexp.MustCompile(`^[A-Za-z0-9\-]{4,40}$`)

// furnitureSaved keeps a product's own numbers right: margin from cost, the size in inches,
// floor price under the selling price, MRP above it, and a barcode used once.
func (h *Handler) furnitureSaved(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, op string, before, p *Row) (*Row, error) {
	if op == "delete" || a.Source == sourceFurniture || !h.furnitureTrade(ctx, tx, ws) {
		return p, nil
	}
	price := p.num("unitPrice")
	if p.num("floorPrice") > 0 && price > 0 && p.num("floorPrice") > price {
		return nil, refuse("floorPrice", "The floor price can't be above the selling price.")
	}
	if p.num("mrp") > 0 && price > p.num("mrp") {
		return nil, refuse("unitPrice", "The selling price can't be above the MRP.")
	}
	if b := strings.TrimSpace(p.text("barcode")); b != "" {
		if !barcodeRe.MatchString(b) {
			return nil, refuse("barcode", "A barcode is 4 to 40 letters, digits or dashes.")
		}
		var other int
		_ = tx.QueryRow(ctx, `SELECT count(*) FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'catalog_items' AND deleted_at IS NULL AND custom->>'barcode' = $2 AND id <> $3`, ws, b, p.uuid()).Scan(&other)
		if other > 0 {
			return nil, refuse("barcode", "Another product already has this barcode.")
		}
	}
	set := map[string]any{}
	if price > 0 && p.num("cost") > 0 {
		set["margin"] = round2(price - p.num("cost"))
		set["marginPct"] = round2((price - p.num("cost")) / price * 100)
	}
	if p.num("lengthCm") > 0 && p.num("widthCm") > 0 && p.num("heightCm") > 0 {
		in := func(cm float64) string {
			return strings.TrimSuffix(strings.TrimRight(fmt.Sprintf("%.1f", cm/2.54), "0"), ".")
		}
		set["dimensionsInches"] = in(p.num("lengthCm")) + " × " + in(p.num("widthCm")) + " × " + in(p.num("heightCm")) + " in"
	}
	for k, v := range set {
		if fmt.Sprint(p.Values[k]) == fmt.Sprint(v) {
			delete(set, k)
		}
	}
	if len(set) == 0 {
		return p, nil
	}
	return h.updateValues(ctx, tx, ws, specFor("catalog_items"), p.uuid(), systemActor(sourceFurniture), set, nil, nil)
}

// furnitureDeleteGate: a product that was quoted or sold can only be discontinued.
func (h *Handler) furnitureDeleteGate(ctx context.Context, tx pgx.Tx, ws uuid.UUID, key string, r *Row) error {
	if key != "catalog_items" || !h.furnitureTrade(ctx, tx, ws) {
		return nil
	}
	var used int
	_ = tx.QueryRow(ctx, `SELECT count(*) FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'line_items' AND deleted_at IS NULL AND custom->>'itemId' = $2`, ws, r.ID).Scan(&used)
	if used > 0 {
		return shared.NewError(http.StatusUnprocessableEntity, "product_in_use", "This product is on a quote or order, so it can't be deleted. Mark it Inactive (discontinued) instead.")
	}
	return nil
}

// ---- categories ----

func (h *Handler) categorySaved(ctx context.Context, tx pgx.Tx, ws uuid.UUID, a actorInfo, op string, before, c *Row) (*Row, error) {
	if op == "delete" || a.Source == sourceFurniture {
		return c, nil
	}
	level, path := 1.0, c.Title
	if id := c.id("parentId"); id != uuid.Nil {
		if id == c.uuid() {
			return nil, refuse("parentId", "A category can't be its own parent.")
		}
		parent, _, err := h.getRow(ctx, tx, ws, specFor("product_categories"), id, nil)
		if err != nil {
			return nil, refuse("parentId", "Pick the parent category.")
		}
		level = parent.num("level") + 1
		if level > 3 {
			return nil, refuse("parentId", "Categories go three levels deep at most.")
		}
		path = firstNonEmpty(parent.text("path"), parent.Title) + " › " + c.Title
	}
	set := map[string]any{"level": level, "path": path}
	if !c.has("status") {
		set["status"] = "active"
	}
	for k, v := range set {
		if fmt.Sprint(c.Values[k]) == fmt.Sprint(v) {
			delete(set, k)
		}
	}
	if len(set) == 0 {
		return c, nil
	}
	return h.updateValues(ctx, tx, ws, specFor("product_categories"), c.uuid(), systemActor(sourceFurniture), set, nil, nil)
}

var furnitureTree = []struct {
	name string
	subs []string
}{
	{"Living room", []string{"Sofas", "Centre tables", "TV units", "Shoe racks", "Accent chairs"}},
	{"Bedroom", []string{"Beds", "Wardrobes", "Dressing tables", "Side tables", "Mattresses"}},
	{"Dining", []string{"Dining sets", "Dining chairs", "Crockery units"}},
	{"Office", []string{"Office chairs", "Desks", "Workstations", "Filing cabinets", "Conference tables"}},
	{"Kids", []string{"Bunk beds", "Study tables", "Kids' wardrobes"}},
	{"Outdoor", []string{"Garden sets", "Swings"}},
	{"Decor and accessories", []string{"Cushions", "Mirrors", "Lamps", "Rugs"}},
	{"Services", []string{"Assembly", "Installation", "Polishing", "Upholstery", "Carpentry"}},
}

var sofaKinds = []string{"3-seater", "L-shape", "Recliner", "Sofa-cum-bed"}
var bedKinds = []string{"Single", "Double", "Queen", "King", "Hydraulic storage"}

// seedFurniture gives a new furniture shop its category tree, once.
func (h *Handler) seedFurniture(ctx context.Context, ws uuid.UUID) {
	if specFor("product_categories") == nil || !h.furnitureTrade(ctx, h.store.Pool, ws) {
		return
	}
	_ = h.store.WithTx(ctx, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'product_categories'`, ws).Scan(&n); err != nil || n > 0 {
			return err
		}
		mk := func(name, parent string) (*Row, error) {
			v := map[string]any{"name": name, "status": "active"}
			if parent != "" {
				v["parentId"] = parent
			}
			return h.createRecord(ctx, tx, ws, specFor("product_categories"), systemActor("setup"), v)
		}
		for i, top := range furnitureTree {
			t, err := mk(top.name, "")
			if err != nil {
				return err
			}
			_, _ = h.updateValues(ctx, tx, ws, specFor("product_categories"), t.uuid(), systemActor(sourceFurniture), map[string]any{"sortOrder": float64(i + 1)}, nil, nil)
			for _, s := range top.subs {
				sub, err := mk(s, t.ID)
				if err != nil {
					return err
				}
				kinds := map[string][]string{"Sofas": sofaKinds, "Beds": bedKinds}[s]
				for _, k := range kinds {
					if _, err := mk(k, sub.ID); err != nil {
						return err
					}
				}
			}
		}
		return nil
	})
}

func init() {
	prev := platform.AfterTradeSetup
	platform.AfterTradeSetup = func(ctx context.Context, ws uuid.UUID) {
		if prev != nil {
			prev(ctx, ws)
		}
		if furnitureHandler != nil {
			furnitureHandler.seedFurniture(ctx, ws)
		}
	}
}

// furnitureHandler is the running record engine, for the business-created hook.
var furnitureHandler *Handler

// ---- variants ----

type variantInput struct {
	Sizes     []string           `json:"sizes"`
	Colours   []string           `json:"colours"`
	Materials []string           `json:"materials"`
	Fabrics   []string           `json:"fabrics"`
	Extra     map[string]float64 `json:"extra"` // option → amount added to the base price
}

// POST /catalog_items/{id}/variants — one product per size × colour × material × fabric, each with
// its own SKU and price (base + the options' extra amounts). Existing ones are kept, not doubled.
func (h *Handler) handleBuildVariants(w http.ResponseWriter, r *http.Request) {
	sc := scopeFrom(r.Context())
	spec := specFor("catalog_items")
	if spec == nil || !sc.Can("catalog_items", "create") {
		shared.WriteError(w, r, errForbidden)
		return
	}
	id, err := uuid.Parse(chi.URLParam(r, "id"))
	if err != nil {
		shared.WriteError(w, r, shared.NotFound("record_not_found"))
		return
	}
	var in variantInput
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<16)).Decode(&in); err != nil {
		shared.WriteError(w, r, shared.Validation(map[string]string{"sizes": "Send the options."}))
		return
	}
	clean := func(l []string) []string {
		out, seen := []string{}, map[string]bool{}
		for _, v := range l {
			v = strings.TrimSpace(v)
			if v != "" && !seen[strings.ToLower(v)] {
				seen[strings.ToLower(v)] = true
				out = append(out, v)
			}
		}
		if len(out) == 0 {
			return []string{""}
		}
		return out
	}
	sizes, colours, materials, fabrics := clean(in.Sizes), clean(in.Colours), clean(in.Materials), clean(in.Fabrics)
	total := len(sizes) * len(colours) * len(materials) * len(fabrics)
	if total < 2 || total > 200 {
		shared.WriteError(w, r, shared.Validation(map[string]string{"sizes": "Choose options that make between 2 and 200 variants."}))
		return
	}
	ctx := r.Context()
	made := 0
	err = h.store.WithTx(ctx, func(tx pgx.Tx) error {
		base, _, err := h.getRow(ctx, tx, sc.WS, spec, id, nil)
		if err != nil {
			return err
		}
		if base.has("parentProductId") {
			return shared.Validation(map[string]string{"sizes": "Build variants from the main product, not from a variant."})
		}
		sku := firstNonEmpty(base.text("sku"), base.Code)
		code := func(v string) string {
			v = strings.ToUpper(regexp.MustCompile(`[^A-Za-z0-9]`).ReplaceAllString(v, ""))
			if len(v) > 4 {
				v = v[:4]
			}
			return v
		}
		copyKeys := []string{"unit", "taxRate", "hsnCode", "categoryId", "brand", "modelNumber", "productType", "collection", "lengthCm", "widthCm", "heightCm", "seatHeightCm",
			"weightKg", "seats", "primaryMaterial", "finish", "upholstery", "storageType", "assemblyRequired", "assemblyMinutes", "boxes", "fragile", "needsTwoPeople",
			"deliveryLeadDays", "warrantyFrameMonths", "warrantyMechanismMonths", "warrantyFabricMonths", "warrantyPolishMonths", "warrantyTerms", "itemType", "cost", "description"}
		a := actorFromRequest(r, "ui")
		for _, s := range sizes {
			for _, c := range colours {
				for _, m := range materials {
					for _, f := range fabrics {
						parts := []string{}
						suffix := []string{}
						extra := 0.0
						for _, o := range []string{s, c, m, f} {
							if o != "" {
								parts = append(parts, o)
								suffix = append(suffix, code(o))
								extra += in.Extra[o]
							}
						}
						vsku := sku + "-" + strings.Join(suffix, "-")
						var exists int
						_ = tx.QueryRow(ctx, `SELECT count(*) FROM crm.object_records WHERE workspace_id = $1 AND object_key = 'catalog_items' AND deleted_at IS NULL AND custom->>'sku' = $2`, sc.WS, vsku).Scan(&exists)
						if exists > 0 {
							continue
						}
						v := map[string]any{"name": base.Title + " — " + strings.Join(parts, " / "), "sku": vsku, "unitPrice": round2(base.num("unitPrice") + extra),
							"parentProductId": base.ID, "variantSize": s, "variantColour": c, "variantMaterial": m, "variantFabric": f, "status": firstNonEmpty(base.text("status"), "active")}
						if base.num("mrp") > 0 {
							v["mrp"] = round2(base.num("mrp") + extra)
						}
						if base.num("floorPrice") > 0 {
							v["floorPrice"] = round2(base.num("floorPrice") + extra)
						}
						for _, k := range copyKeys {
							if _, ok := v[k]; !ok && base.Values[k] != nil {
								v[k] = base.Values[k]
							}
						}
						clean(nil)
						for k, val := range v {
							if s, ok := val.(string); ok && s == "" {
								delete(v, k)
							}
						}
						if _, err := h.createRecord(ctx, tx, sc.WS, spec, a, v); err != nil {
							return err
						}
						made++
					}
				}
			}
		}
		return nil
	})
	if err != nil {
		shared.WriteError(w, r, err)
		return
	}
	h.bus.Kick()
	shared.WriteJSON(w, http.StatusCreated, map[string]any{"created": made, "combinations": total})
}
