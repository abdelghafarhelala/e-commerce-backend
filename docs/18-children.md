# Children and sizes

`src/children/`: which size fits a child, and the children a customer saved.

## Which size? (public)

| Method | Path | Answer |
|---|---|---|
| GET | `/store/sizes` | The size chart: every size with a height, small first |
| GET | `/store/sizes/find?cm=71` | `{ size, nextSize }` |
| GET | `/store/sizes/find?months=8` | The same from the age. With both, the height counts |

- `size` is the smallest one that isn't too short. `null`: taller than the biggest one.
- Neither `cm` nor `months`: `400 HEIGHT_OR_AGE_NEEDED`. Nothing is saved.

## Her children (logged in)

| Method | Path | Body |
|---|---|---|
| GET | `/children` | |
| POST | `/children` | `{ name, birthday, heightCm? }`, at most 10 (`409 TOO_MANY_CHILDREN`) |
| PATCH | `/children/:id` | `name`, `birthday` |
| DELETE | `/children/:id` | |
| PUT | `/children/:id/heights/today` | `{ cm }`, 40 to 160. A second one today replaces the first |
| DELETE | `/children/:id/heights/:on` | Takes a wrong one away |

```json
{
  "id": "…", "name": "ياسين", "birthday": "2026-04-20",
  "heights": [{ "on": "2026-12-27", "cm": 71 }],
  "size": { "key": "6-9m", "…": "…" }, "nextSize": { "key": "9-12m", "…": "…" },
  "by": "height", "isNearNext": false, "measureAgain": false
}
```

- A birthday is a day in the last 14 years, else `400 BAD_BIRTHDAY`. "Today" is today in Egypt.
- Somebody else's child is a `404`, like an address.

## How today's size is found (`sizing.ts`, `growth.ts`)

Like a tailor who measured the child in September and sews in December: add what a child of this age usually grows.

1. The last height, plus the usual growth since that day. A tall child stays tall.
2. No height yet: the usual height of this age, plus 1.3 cm, because size charts are cut a little larger than the usual child (`by: "age"`).
3. `isNearNext`: in two months the child is taller than the size.
4. `measureAgain`: the last height is older than 3 months, or 6 months from the age of two.

The usual heights are the middle of the [World Health Organization's tables](https://www.who.int/tools/child-growth-standards/standards/length-height-for-age), the average of boys and girls. They only choose a size. They never say whether a child grows well.

## Privacy

- Only a first name, a birthday and heights. Not "boy or girl", and never a photo. Other fields in a request are dropped.
- There is **no route for the staff**.
- Deleted with the account (`OWNED_COLLECTIONS` in `users.service.ts`).
