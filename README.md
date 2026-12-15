# Dali jsme jídlo

Download your JSON export from [Foodora](https://www.foodora.cz/account) under
**Osobní údaje → Stáhnout JSON**. Open [Dali jsme jídlo](https://jirihofman.github.io/dali-jsme-jidlo/)
and select the downloaded file to explore spending, restaurants and meals.
The page processes exports in browser memory. Reloading clears the view.

## JSON imports

Select one or more Foodora or Dáme jídlo exports together. Valid files replace
the current view in selection order. The first valid file supplies the profile
and addresses. Invalid or unreadable files produce an on-page error. If every
file fails, the previous dashboard remains visible.

Exports need a `profile` object and an `orders` array. The `addresses` array is
optional. Each order needs a valid `created_at`, a string `restaurant_name`
and a numeric `cart.total`. Meal entries in `cart.items` need a string `name`
and numeric `quantity` and `price`. Orders with missing or null `items`
contribute to spending and restaurant counts. The status reports how many
lack meal details.

### Overlapping exports

The file list shows each file's original count. The dashboard counts matching
orders across exports once, preserving repeated orders within a single file.
Matching uses the profile's email, falling back to phone and then name, plus
an order ID when available. Otherwise it compares timestamp to the second,
restaurant and total. Date-only records require an exact copy. For matching,
legacy timestamps in `YYYY-MM-DD HH:mm:ss` are treated as UTC and converted
to Prague time. The first matching copy wins unless a later copy supplies
missing meal details.

This is a best-effort match. Changed prices, restaurant names or timestamps
can leave duplicates. Distinct orders with identical matching fields can
collide. Check the overlap warning and duplicate count before using totals.

## Browser agents and WebMCP

See [llms.txt](llms.txt) for the download steps, file picker selectors,
import states and tool arguments. The native picker works independently of
[WebMCP](https://developer.chrome.com/docs/ai/webmcp/imperative-api).

| Tool | Result |
| --- | --- |
| `get_import_instructions` | Account URL and import steps |
| `get_import_status` | Latest attempt, counts, date range and validation messages |
| `get_order_summary` | Whole-batch spending and order count, independent of month filters |
| `import_foodora_json` | Import supplied JSON strings and report results, including per-file errors |

The three read-only tools omit profile fields, filenames and raw orders.
For local files use the picker. The WebMCP importer accepts text and has
no access to local paths.

Run the regression tests with `node --test tests/import.test.cjs`.

## Roadmap

No improvements planned. Ping me if you feel something is missing. Or even better - create an issue or PR.
