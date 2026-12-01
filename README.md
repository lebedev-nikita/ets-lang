# ETS-Lang

Use Volar.js

## keywords
  - service
  - throws
  - return

## Syntax examples

### service
```ts
function getUser(userId: number) {
  const db = service Database;
  const user = await db.query`
    SELECT * 
    FROM "user" 
    WHERE user_id = ${userId}
  `

  if (user === null) throw {
    type: "user not found"
  }
}

function test1() {
  const user = getUser(123)!;
}

function test2() {
  const data = JSON.parse("bad json")?;  // "JSON.parse error"
  const data = JSON.parse("bad json")?!; // "JSON.parse error"
  
}
```

### enum

```ts
enum Direction {
  Up = 1,
  Down,
  Left,
  Right,
}

function fn(dir: Direction) {
  if (dir === .Up) {
    return 'up'
  }
  throw new Error()
}
```
