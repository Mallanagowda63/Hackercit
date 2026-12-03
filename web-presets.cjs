/*
 * Ready-made web projects: starter templates for the IDE, and complete scenario questions
 * (statement, starter files, reference solution, checks) that admins can add in one click and
 * then edit. Served to the browser as /web-presets.js (window.DevOrbitWebPresets) and
 * require()d by the tests that make sure every solution passes its own checks.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DevOrbitWebPresets = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var BASE_CSS = [
    "* { box-sizing: border-box; }",
    "body { font-family: system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f4f5f7; color: #1f2328; }",
    ".card { background: #fff; padding: 28px; border-radius: 12px; width: min(360px, 92vw); box-shadow: 0 8px 30px rgba(0,0,0,0.08); }",
    "h1 { margin: 0 0 18px; font-size: 22px; }",
    "label { display: block; font-size: 14px; margin: 12px 0 6px; }",
    "input { width: 100%; padding: 10px 12px; border: 1px solid #cfd4dc; border-radius: 8px; font-size: 15px; }",
    "button { margin-top: 18px; width: 100%; padding: 11px; border: 0; border-radius: 8px; background: #2563eb; color: #fff; font-size: 15px; cursor: pointer; }",
    ".error { color: #c62828; }",
    ".success { color: #1b7f3b; }",
  ].join("\n");

  // ── IDE templates ─────────────────────────────────────────────────────────
  var templates = [
    {
      id: "blank",
      label: "Blank page",
      files: [
        { name: "index.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>My page</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <h1>Hello, world!</h1>\n  <button id=\"btn\">Click me</button>\n  <p id=\"out\"></p>\n\n  <script src=\"script.js\"></script>\n</body>\n</html>\n" },
        { name: "style.css", code: "body {\n  font-family: system-ui, sans-serif;\n  padding: 32px;\n}\n" },
        { name: "script.js", code: "let clicks = 0;\n\ndocument.getElementById(\"btn\").addEventListener(\"click\", () => {\n  clicks += 1;\n  document.getElementById(\"out\").textContent = `Clicked ${clicks} times`;\n  console.log(\"clicked\", clicks);\n});\n" },
      ],
    },
    {
      id: "fullstack",
      label: "Full stack (HTML + Express API)",
      files: [
        { name: "index.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Notes</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <div class=\"card\">\n    <h1>Notes</h1>\n    <form id=\"noteForm\">\n      <input id=\"note\" placeholder=\"Write a note\">\n      <button type=\"submit\">Add</button>\n    </form>\n    <ul id=\"notes\"></ul>\n  </div>\n  <script src=\"script.js\"></script>\n</body>\n</html>\n" },
        { name: "style.css", code: BASE_CSS + "\nul { padding-left: 18px; }\n" },
        { name: "script.js", code: "const list = document.getElementById(\"notes\");\n\nasync function loadNotes() {\n  const res = await fetch(\"/api/notes\");\n  const notes = await res.json();\n  list.innerHTML = notes.map((n) => `<li>${n.text}</li>`).join(\"\");\n}\n\ndocument.getElementById(\"noteForm\").addEventListener(\"submit\", async (e) => {\n  e.preventDefault();\n  const input = document.getElementById(\"note\");\n  if (!input.value.trim()) return;\n  await fetch(\"/api/notes\", {\n    method: \"POST\",\n    headers: { \"Content-Type\": \"application/json\" },\n    body: JSON.stringify({ text: input.value.trim() }),\n  });\n  input.value = \"\";\n  loadNotes();\n});\n\nloadNotes();\n" },
        { name: "server.js", code: "// Your backend. It runs like an Express server; fetch(\"/api/...\") from your pages reaches it.\nconst express = require(\"express\");\nconst app = express();\napp.use(express.json());\n\nconst notes = [{ id: 1, text: \"My first note\" }];\n\napp.get(\"/api/notes\", (req, res) => {\n  res.json(notes);\n});\n\napp.post(\"/api/notes\", (req, res) => {\n  const note = { id: notes.length + 1, text: req.body.text };\n  notes.push(note);\n  res.status(201).json(note);\n});\n\napp.listen(3000, () => console.log(\"Server running on port 3000\"));\n" },
      ],
    },
  ];

  // ── Scenario questions ────────────────────────────────────────────────────
  var loginStarterHtml = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Login</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <!-- Build the login form here -->\n\n  <script src=\"script.js\"></script>\n</body>\n</html>\n";

  var loginSolutionHtml = "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Login</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <div class=\"card\">\n    <h1>Login</h1>\n    <form id=\"loginForm\" novalidate>\n      <label for=\"email\">Email</label>\n      <input type=\"email\" id=\"email\" name=\"email\">\n      <label for=\"password\">Password</label>\n      <input type=\"password\" id=\"password\" name=\"password\">\n      <button type=\"submit\" id=\"loginBtn\">Login</button>\n      <p id=\"message\"></p>\n    </form>\n  </div>\n  <script src=\"script.js\"></script>\n</body>\n</html>\n";

  var questions = [
    {
      id: "login-form",
      label: "Login form with validation (front end)",
      title: "Login Form with Validation",
      difficulty: "Easy",
      marks: 20,
      category: "Web",
      statement: [
        "**Scenario:** A college portal needs a simple login page.",
        "",
        "Build it in `index.html`, `style.css` and `script.js`:",
        "",
        "1. A form with id `loginForm` containing an email input with id `email`, a password input with id `password` and a submit button with id `loginBtn`.",
        "2. A paragraph with id `message` for feedback.",
        "3. When the form is submitted with an empty email or password, show `Please fill in all fields` in `#message` and do not reload the page.",
        "4. When the email does not contain `@`, show `Enter a valid email`.",
        "5. When the password is shorter than 6 characters, show `Password must be at least 6 characters`.",
        "6. Otherwise show `Login successful`.",
        "7. Error messages use the class `error` and the success message uses the class `success`.",
      ].join("\n"),
      files: [
        { name: "index.html", code: loginStarterHtml },
        { name: "style.css", code: BASE_CSS + "\n" },
        { name: "script.js", code: "// Handle the form's submit event here.\n" },
      ],
      solution: [
        { name: "index.html", code: loginSolutionHtml },
        { name: "style.css", code: BASE_CSS + "\n" },
        { name: "script.js", code: "const form = document.getElementById(\"loginForm\");\nconst message = document.getElementById(\"message\");\n\nfunction show(text, type) {\n  message.textContent = text;\n  message.className = type;\n}\n\nform.addEventListener(\"submit\", (event) => {\n  event.preventDefault();\n  const email = document.getElementById(\"email\").value.trim();\n  const password = document.getElementById(\"password\").value;\n\n  if (!email || !password) return show(\"Please fill in all fields\", \"error\");\n  if (!email.includes(\"@\")) return show(\"Enter a valid email\", \"error\");\n  if (password.length < 6) return show(\"Password must be at least 6 characters\", \"error\");\n  show(\"Login successful\", \"success\");\n});\n" },
      ],
      checks: [
        { id: "structure", label: "Form has the email input, password input, button and message", points: 3, script: "expect(exists('form#loginForm'), 'Add a form with id \"loginForm\"');\nexpect(exists('#loginForm input#email'), 'Add an input with id \"email\" inside the form');\nexpect(attr('#email', 'type') === 'email', 'The email input should have type=\"email\"');\nexpect(attr('#password', 'type') === 'password', 'Add a password input with id \"password\" and type=\"password\"');\nexpect(exists('#loginBtn'), 'Add a submit button with id \"loginBtn\"');\nexpect(exists('#message'), 'Add a paragraph with id \"message\"');" },
        { id: "empty", label: "Empty form shows \"Please fill in all fields\"", points: 4, script: "await submit('#loginForm');\nexpect(page() === 'index.html', 'The page reloaded. Call event.preventDefault() in the submit handler.');\nexpect(text('#message') === 'Please fill in all fields', 'Expected \"Please fill in all fields\", got \"' + text('#message') + '\"');\nexpect($('#message').classList.contains('error'), 'The message should have the class \"error\"');" },
        { id: "bad-email", label: "Invalid email shows \"Enter a valid email\"", points: 4, script: "await fill('#email', 'student.college.edu');\nawait fill('#password', 'secret123');\nawait submit('#loginForm');\nexpect(text('#message') === 'Enter a valid email', 'Expected \"Enter a valid email\", got \"' + text('#message') + '\"');" },
        { id: "short-password", label: "Short password shows the length message", points: 4, script: "await fill('#email', 'student@college.edu');\nawait fill('#password', '123');\nawait submit('#loginForm');\nexpect(text('#message') === 'Password must be at least 6 characters', 'Got \"' + text('#message') + '\"');" },
        { id: "success", label: "Valid details show \"Login successful\" in green class", points: 5, script: "await fill('#email', 'student@college.edu');\nawait fill('#password', 'secret123');\nawait click('#loginBtn');\nexpect(text('#message') === 'Login successful', 'Expected \"Login successful\", got \"' + text('#message') + '\"');\nexpect($('#message').classList.contains('success'), 'The success message should have the class \"success\"');" },
      ],
    },
    {
      id: "fullstack-login",
      label: "Full-stack login (Express API + dashboard)",
      title: "Full-Stack Login with an API",
      difficulty: "Medium",
      marks: 30,
      category: "Web",
      statement: [
        "**Scenario:** Build the login flow of a student portal: a login page, a backend API, and a dashboard.",
        "",
        "**Backend (`server.js`, Express):**",
        "1. Keep a list of users. It must contain `{ email: \"asha@college.edu\", password: \"asha@123\", name: \"Asha\" }`.",
        "2. `POST /api/login` with JSON `{ email, password }`:",
        "   - missing email or password: status **400** and `{ \"message\": \"Email and password are required\" }`",
        "   - wrong email or password: status **401** and `{ \"message\": \"Invalid email or password\" }`",
        "   - correct: status **200** and `{ \"name\": \"Asha\" }`",
        "",
        "**Login page (`index.html` + `script.js`):**",
        "3. Form `#loginForm` with inputs `#email` and `#password`, a submit button, and `#message`.",
        "4. On submit, send the details to `/api/login` with `fetch`. On failure show the server's `message` in `#message`.",
        "5. On success save the user's name with `localStorage.setItem(\"user\", name)` and go to `dashboard.html`.",
        "",
        "**Dashboard (`dashboard.html`):**",
        "6. Show `Welcome, <name>` in an element with id `welcome`, using the saved name.",
      ].join("\n"),
      files: [
        { name: "index.html", code: loginStarterHtml },
        { name: "style.css", code: BASE_CSS + "\n" },
        { name: "script.js", code: "// Send the login details to /api/login with fetch.\n" },
        { name: "dashboard.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Dashboard</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <!-- Show the welcome message here -->\n</body>\n</html>\n" },
        { name: "server.js", code: "const express = require(\"express\");\nconst app = express();\napp.use(express.json());\n\nconst users = [\n  { email: \"asha@college.edu\", password: \"asha@123\", name: \"Asha\" },\n];\n\n// Add POST /api/login here.\n\napp.listen(3000, () => console.log(\"Server running on port 3000\"));\n" },
      ],
      solution: [
        { name: "index.html", code: loginSolutionHtml },
        { name: "style.css", code: BASE_CSS + "\n" },
        { name: "script.js", code: "document.getElementById(\"loginForm\").addEventListener(\"submit\", async (event) => {\n  event.preventDefault();\n  const message = document.getElementById(\"message\");\n  const res = await fetch(\"/api/login\", {\n    method: \"POST\",\n    headers: { \"Content-Type\": \"application/json\" },\n    body: JSON.stringify({\n      email: document.getElementById(\"email\").value.trim(),\n      password: document.getElementById(\"password\").value,\n    }),\n  });\n  const data = await res.json();\n  if (!res.ok) {\n    message.textContent = data.message;\n    message.className = \"error\";\n    return;\n  }\n  localStorage.setItem(\"user\", data.name);\n  window.location.href = \"dashboard.html\";\n});\n" },
        { name: "dashboard.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Dashboard</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <div class=\"card\"><h1 id=\"welcome\"></h1></div>\n  <script>\n    document.getElementById(\"welcome\").textContent = \"Welcome, \" + localStorage.getItem(\"user\");\n  </script>\n</body>\n</html>\n" },
        { name: "server.js", code: "const express = require(\"express\");\nconst app = express();\napp.use(express.json());\n\nconst users = [\n  { email: \"asha@college.edu\", password: \"asha@123\", name: \"Asha\" },\n];\n\napp.post(\"/api/login\", (req, res) => {\n  const { email, password } = req.body;\n  if (!email || !password) {\n    return res.status(400).json({ message: \"Email and password are required\" });\n  }\n  const user = users.find((u) => u.email === email && u.password === password);\n  if (!user) {\n    return res.status(401).json({ message: \"Invalid email or password\" });\n  }\n  res.json({ name: user.name });\n});\n\napp.listen(3000, () => console.log(\"Server running on port 3000\"));\n" },
      ],
      checks: [
        { id: "api-missing", label: "API: missing fields return 400", points: 4, script: "const r = await api('POST', '/api/login', { email: '' });\nexpect(r.status === 400, 'POST /api/login without a password should return 400, got ' + r.status);\nexpect(r.body && r.body.message === 'Email and password are required', 'Expected message \"Email and password are required\"');" },
        { id: "api-wrong", label: "API: wrong password returns 401", points: 5, script: "const r = await api('POST', '/api/login', { email: 'asha@college.edu', password: 'wrong' });\nexpect(r.status === 401, 'A wrong password should return 401, got ' + r.status);\nexpect(r.body && r.body.message === 'Invalid email or password', 'Expected message \"Invalid email or password\"');" },
        { id: "api-ok", label: "API: correct login returns 200 and the name", points: 5, script: "const r = await api('POST', '/api/login', { email: 'asha@college.edu', password: 'asha@123' });\nexpect(r.status === 200, 'A correct login should return 200, got ' + r.status);\nexpect(r.body && r.body.name === 'Asha', 'The response should be { name: \"Asha\" }');" },
        { id: "page-error", label: "Page shows the server's error message", points: 5, script: "expect(exists('#loginForm') && exists('#email') && exists('#password') && exists('#message'), 'The login page needs #loginForm, #email, #password and #message');\nawait fill('#email', 'asha@college.edu');\nawait fill('#password', 'wrong');\nawait submit('#loginForm');\nexpect(calls.some((c) => c.method === 'POST' && c.path === '/api/login'), 'The form should send a POST request to /api/login');\nexpect(page() === 'index.html', 'Stay on the login page when the login fails');\nexpect(text('#message') === 'Invalid email or password', 'Show the server message in #message, got \"' + text('#message') + '\"');" },
        { id: "page-success", label: "Correct login opens the dashboard with a welcome", points: 11, script: "await fill('#email', 'asha@college.edu');\nawait fill('#password', 'asha@123');\nawait submit('#loginForm');\nexpect(storage.local.user === 'Asha', 'Save the name with localStorage.setItem(\"user\", name)');\nexpect(page() === 'dashboard.html', 'After a successful login go to dashboard.html (still on ' + page() + ')');\nexpect(text('#welcome') === 'Welcome, Asha', 'The dashboard should show \"Welcome, Asha\" in #welcome, got \"' + text('#welcome') + '\"');" },
      ],
    },
    {
      id: "signup-api",
      label: "Signup with an API (Express + form)",
      title: "Student Signup with an API",
      difficulty: "Medium",
      marks: 30,
      category: "Web",
      statement: [
        "**Scenario:** New students must be able to create an account.",
        "",
        "**Backend (`server.js`):**",
        "1. `POST /api/signup` with JSON `{ name, email, password }`:",
        "   - any field missing: **400** `{ \"message\": \"All fields are required\" }`",
        "   - email already registered: **409** `{ \"message\": \"Email already registered\" }`",
        "   - otherwise save the user and reply **201** `{ \"message\": \"Account created\" }`",
        "2. `GET /api/users/count` replies `{ \"count\": <number of users> }` (starts at 0).",
        "",
        "**Page (`index.html` + `script.js`):**",
        "3. Form `#signupForm` with inputs `#name`, `#email`, `#password` and a submit button.",
        "4. On submit, send the data to `/api/signup` and show the server's `message` in `#message`.",
        "5. After a successful signup, clear the form.",
      ].join("\n"),
      files: [
        { name: "index.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Sign up</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <!-- Build the signup form here -->\n\n  <script src=\"script.js\"></script>\n</body>\n</html>\n" },
        { name: "style.css", code: BASE_CSS + "\n" },
        { name: "script.js", code: "// Send the form to /api/signup with fetch.\n" },
        { name: "server.js", code: "const express = require(\"express\");\nconst app = express();\napp.use(express.json());\n\nconst users = [];\n\n// Add POST /api/signup and GET /api/users/count here.\n\napp.listen(3000, () => console.log(\"Server running on port 3000\"));\n" },
      ],
      solution: [
        { name: "index.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>Sign up</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <div class=\"card\">\n    <h1>Create account</h1>\n    <form id=\"signupForm\">\n      <label for=\"name\">Name</label>\n      <input id=\"name\">\n      <label for=\"email\">Email</label>\n      <input id=\"email\" type=\"email\">\n      <label for=\"password\">Password</label>\n      <input id=\"password\" type=\"password\">\n      <button type=\"submit\">Sign up</button>\n      <p id=\"message\"></p>\n    </form>\n  </div>\n  <script src=\"script.js\"></script>\n</body>\n</html>\n" },
        { name: "style.css", code: BASE_CSS + "\n" },
        { name: "script.js", code: "const form = document.getElementById(\"signupForm\");\n\nform.addEventListener(\"submit\", async (event) => {\n  event.preventDefault();\n  const body = {\n    name: document.getElementById(\"name\").value.trim(),\n    email: document.getElementById(\"email\").value.trim(),\n    password: document.getElementById(\"password\").value,\n  };\n  const res = await fetch(\"/api/signup\", {\n    method: \"POST\",\n    headers: { \"Content-Type\": \"application/json\" },\n    body: JSON.stringify(body),\n  });\n  const data = await res.json();\n  document.getElementById(\"message\").textContent = data.message;\n  if (res.ok) form.reset();\n});\n" },
        { name: "server.js", code: "const express = require(\"express\");\nconst app = express();\napp.use(express.json());\n\nconst users = [];\n\napp.post(\"/api/signup\", (req, res) => {\n  const { name, email, password } = req.body;\n  if (!name || !email || !password) {\n    return res.status(400).json({ message: \"All fields are required\" });\n  }\n  if (users.some((u) => u.email === email)) {\n    return res.status(409).json({ message: \"Email already registered\" });\n  }\n  users.push({ name, email, password });\n  res.status(201).json({ message: \"Account created\" });\n});\n\napp.get(\"/api/users/count\", (req, res) => {\n  res.json({ count: users.length });\n});\n\napp.listen(3000, () => console.log(\"Server running on port 3000\"));\n" },
      ],
      checks: [
        { id: "api-required", label: "API: missing fields return 400", points: 5, script: "const r = await api('POST', '/api/signup', { name: 'Ravi', email: '' , password: 'x' });\nexpect(r.status === 400, 'Missing fields should return 400, got ' + r.status);\nexpect(r.body && r.body.message === 'All fields are required', 'Expected message \"All fields are required\"');" },
        { id: "api-create", label: "API: signup returns 201 and the count goes up", points: 6, script: "const before = await api('GET', '/api/users/count');\nexpect(before.status === 200 && before.body && before.body.count === 0, 'GET /api/users/count should start with { count: 0 }');\nconst r = await api('POST', '/api/signup', { name: 'Ravi', email: 'ravi@college.edu', password: 'ravi123' });\nexpect(r.status === 201, 'A new signup should return 201, got ' + r.status);\nconst after = await api('GET', '/api/users/count');\nexpect(after.body && after.body.count === 1, 'The count should be 1 after one signup');" },
        { id: "api-duplicate", label: "API: the same email twice returns 409", points: 6, script: "await api('POST', '/api/signup', { name: 'Ravi', email: 'ravi@college.edu', password: 'ravi123' });\nconst r = await api('POST', '/api/signup', { name: 'Ravi 2', email: 'ravi@college.edu', password: 'other1' });\nexpect(r.status === 409, 'A repeated email should return 409, got ' + r.status);\nexpect(r.body && r.body.message === 'Email already registered', 'Expected message \"Email already registered\"');" },
        { id: "page-signup", label: "Form signs up, shows the message and clears", points: 8, script: "expect(exists('#signupForm') && exists('#name') && exists('#email') && exists('#password') && exists('#message'), 'The page needs #signupForm, #name, #email, #password and #message');\nawait fill('#name', 'Meera');\nawait fill('#email', 'meera@college.edu');\nawait fill('#password', 'meera123');\nawait submit('#signupForm');\nexpect(calls.some((c) => c.method === 'POST' && c.path === '/api/signup'), 'The form should POST to /api/signup');\nexpect(text('#message') === 'Account created', 'Show the server message, got \"' + text('#message') + '\"');\nexpect(value('#name') === '' && value('#email') === '', 'Clear the form after a successful signup');" },
        { id: "page-duplicate", label: "Form shows the duplicate-email message", points: 5, script: "for (let i = 0; i < 2; i += 1) {\n  await fill('#name', 'Meera');\n  await fill('#email', 'meera@college.edu');\n  await fill('#password', 'meera123');\n  await submit('#signupForm');\n}\nexpect(text('#message') === 'Email already registered', 'The second signup should show \"Email already registered\", got \"' + text('#message') + '\"');" },
      ],
    },
    {
      id: "todo-app",
      label: "To-do list app (front end + localStorage)",
      title: "To-Do List App",
      difficulty: "Medium",
      marks: 25,
      category: "Web",
      statement: [
        "**Scenario:** Build a to-do list that remembers tasks.",
        "",
        "1. An input `#taskInput` and a button `#addBtn`. Clicking the button adds the typed task to the list `#taskList` as an `<li>` and clears the input. Empty tasks are not added.",
        "2. Each `<li>` contains the task text in a `<span>` and a delete button with the class `delete`. Clicking it removes the task.",
        "3. Clicking a task's `<span>` toggles the class `done` on its `<li>`.",
        "4. `#count` always shows the number of tasks, for example `2 tasks`.",
        "5. Save the tasks in `localStorage` under the key `tasks` (a JSON array of task texts) so they come back after a reload.",
      ].join("\n"),
      files: [
        { name: "index.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>To-do</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <!-- Build the to-do app here -->\n\n  <script src=\"script.js\"></script>\n</body>\n</html>\n" },
        { name: "style.css", code: BASE_CSS + "\n.done span { text-decoration: line-through; }\n" },
        { name: "script.js", code: "// Your to-do list code.\n" },
      ],
      solution: [
        { name: "index.html", code: "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\">\n  <title>To-do</title>\n  <link rel=\"stylesheet\" href=\"style.css\">\n</head>\n<body>\n  <div class=\"card\">\n    <h1>To-do</h1>\n    <input id=\"taskInput\" placeholder=\"New task\">\n    <button id=\"addBtn\">Add</button>\n    <ul id=\"taskList\"></ul>\n    <p id=\"count\">0 tasks</p>\n  </div>\n  <script src=\"script.js\"></script>\n</body>\n</html>\n" },
        { name: "style.css", code: BASE_CSS + "\n.done span { text-decoration: line-through; }\n" },
        { name: "script.js", code: "const input = document.getElementById(\"taskInput\");\nconst list = document.getElementById(\"taskList\");\nconst count = document.getElementById(\"count\");\nlet tasks = JSON.parse(localStorage.getItem(\"tasks\") || \"[]\");\n\nfunction save() {\n  localStorage.setItem(\"tasks\", JSON.stringify(tasks));\n}\n\nfunction render() {\n  list.innerHTML = \"\";\n  tasks.forEach((task, index) => {\n    const li = document.createElement(\"li\");\n    const span = document.createElement(\"span\");\n    span.textContent = task;\n    span.addEventListener(\"click\", () => li.classList.toggle(\"done\"));\n    const del = document.createElement(\"button\");\n    del.textContent = \"Delete\";\n    del.className = \"delete\";\n    del.addEventListener(\"click\", () => {\n      tasks.splice(index, 1);\n      save();\n      render();\n    });\n    li.append(span, del);\n    list.append(li);\n  });\n  count.textContent = tasks.length + (tasks.length === 1 ? \" task\" : \" tasks\");\n}\n\ndocument.getElementById(\"addBtn\").addEventListener(\"click\", () => {\n  const text = input.value.trim();\n  if (!text) return;\n  tasks.push(text);\n  input.value = \"\";\n  save();\n  render();\n});\n\nrender();\n" },
      ],
      checks: [
        { id: "add", label: "Adding a task shows it and clears the input", points: 5, script: "expect(exists('#taskInput') && exists('#addBtn') && exists('#taskList'), 'The page needs #taskInput, #addBtn and #taskList');\nawait fill('#taskInput', 'Study DBMS');\nawait click('#addBtn');\nexpect(count('#taskList li') === 1, 'Clicking Add should add one <li> to #taskList');\nexpect(text('#taskList li span') === 'Study DBMS', 'The task text should be in a <span> inside the <li>');\nexpect(value('#taskInput') === '', 'Clear the input after adding');" },
        { id: "empty", label: "Empty tasks are not added", points: 3, script: "await fill('#taskInput', '   ');\nawait click('#addBtn');\nexpect(count('#taskList li') === 0, 'An empty task should not be added');" },
        { id: "count", label: "#count shows the number of tasks", points: 4, script: "for (const task of ['A', 'B']) { await fill('#taskInput', task); await click('#addBtn'); }\nexpect(/^2 tasks?$/.test(text('#count')), '#count should show \"2 tasks\", got \"' + text('#count') + '\"');" },
        { id: "delete-done", label: "Delete removes a task and clicking toggles done", points: 6, script: "for (const task of ['A', 'B']) { await fill('#taskInput', task); await click('#addBtn'); }\nawait click('#taskList li span');\nexpect($('#taskList li').classList.contains('done'), 'Clicking a task should add the class \"done\" to its <li>');\nawait click('#taskList li .delete');\nexpect(count('#taskList li') === 1, 'The delete button should remove the task');\nexpect(text('#taskList li span') === 'B', 'Deleting the first task should leave \"B\"');" },
        { id: "storage", label: "Tasks are saved in localStorage and come back", points: 7, script: "await fill('#taskInput', 'Pay fees');\nawait click('#addBtn');\nlet saved = [];\ntry { saved = JSON.parse(storage.local.tasks || '[]'); } catch (e) {}\nexpect(Array.isArray(saved) && saved.includes('Pay fees'), 'Save the tasks under the localStorage key \"tasks\" as a JSON array');\nawait open('index.html');\nexpect(text('#taskList').includes('Pay fees'), 'After a reload the saved tasks should be shown again');" },
      ],
    },
  ];

  return { templates: templates, questions: questions };
});
