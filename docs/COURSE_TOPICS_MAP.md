# Course Topics Map

| Topic | Actual implementation |
|---|---|
| Variables, constants, types, operators | `src/app.js`, `src/services/orderService.js` |
| Conditionals and loops | `src/db/seed.js`, `src/app.js` |
| Arrays and objects | `src/app.js`, `src/services/orderService.js` |
| Functions, parameters and return values | `src/services/orderService.js`, `src/services/externalService.js` |
| Arrow functions | Express handlers and middleware throughout `src/` |
| Array/object/string methods | `.map`, `.filter`, `.reduce`, object spread, `trim()` |
| Callbacks | Express middleware and Node SQLite callbacks/listeners |
| Callback APIs | Request logger uses Node `fs.appendFile` callback in `src/middleware/logger.js` |
| Sync and async | SQLite operations are synchronous; Express/external API operations use async I/O |
| Promises | `src/services/externalService.js` |
| then/catch/finally | `fetchJson` in `src/services/externalService.js` |
| async/await | External API routes in `src/app.js` |
| Error handling and throw | `src/utils/errors.js`, `src/middleware/error.js` |
| try/catch/finally | Error handlers and external fetch chain |
| ES Modules | `"type": "module"` and import/export source files |
| npm | `package.json` scripts and dependencies |
| fs and path | `src/db/database.js`, `src/middleware/logger.js` |
| crypto | JWT secret generation and payment references |
| HTTP/REST/JSON | `src/app.js`, `src/server.js` |
| Middleware | Authentication, authorization, logging and error middleware |
| Git and GitHub | Repository branches and pull-request workflow |

