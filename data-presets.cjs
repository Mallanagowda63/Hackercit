/*
 * Ready-made data analytics material (window.DevOrbitDataPresets): sample datasets for the IDE
 * and complete SQL / Excel / dashboard questions admins can add in one click.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DevOrbitDataPresets = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // Fixed pseudo-random numbers, so the datasets are the same everywhere.
  function generator(seed) {
    var state = seed;
    return function () {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
  }
  function pick(rand, list) { return list[Math.floor(rand() * list.length)]; }
  function csv(header, rows) {
    return [header.join(",")].concat(rows.map(function (row) {
      return row.map(function (value) { var s = String(value); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(",");
    })).join("\n") + "\n";
  }

  var salesRows = (function () {
    var rand = generator(7);
    var products = [
      ["Laptop", "Electronics", 52000], ["Headphones", "Electronics", 2500], ["Smartphone", "Electronics", 18000],
      ["Office Chair", "Furniture", 7500], ["Study Table", "Furniture", 9800], ["Bookshelf", "Furniture", 6200],
      ["Notebook Pack", "Stationery", 240], ["Pen Set", "Stationery", 180], ["Backpack", "Accessories", 1500], ["Water Bottle", "Accessories", 450],
    ];
    var regions = ["North", "South", "East", "West"];
    var segments = ["Consumer", "Corporate", "Student"];
    var rows = [];
    for (var i = 0; i < 60; i += 1) {
      var product = pick(rand, products);
      var month = 1 + Math.floor(i / 10);
      var day = 1 + Math.floor(rand() * 28);
      var quantity = 1 + Math.floor(rand() * (product[2] > 10000 ? 3 : 8));
      var discount = pick(rand, [0, 0, 0, 5, 10, 15]);
      var sales = Math.round(quantity * product[2] * (100 - discount)) / 100;
      rows.push(["ORD" + (1001 + i), "2025-" + (month < 10 ? "0" : "") + month + "-" + (day < 10 ? "0" : "") + day, pick(rand, regions), pick(rand, segments), product[1], product[0], quantity, product[2], discount, sales]);
    }
    return rows;
  })();
  var SALES_CSV = csv(["order_id", "order_date", "region", "segment", "category", "product", "quantity", "unit_price", "discount_pct", "sales"], salesRows);

  var EMPLOYEES_CSV = csv(["emp_id", "name", "dept_id", "city", "gender", "salary", "join_year", "rating"], (function () {
    var rand = generator(11);
    var names = ["Aarav", "Diya", "Kabir", "Ananya", "Rohan", "Isha", "Vikram", "Meera", "Arjun", "Sneha", "Karan", "Pooja", "Nikhil", "Riya", "Siddharth", "Tanvi", "Rahul", "Neha", "Aditya", "Kavya", "Manish", "Shruti", "Varun", "Nisha", "Harsh"];
    var cities = ["Bengaluru", "Mumbai", "Pune", "Hyderabad", "Chennai"];
    return names.map(function (name, i) {
      var dept = 1 + (i % 5);
      var base = [0, 42000, 55000, 38000, 61000, 47000][dept];
      return [101 + i, name, dept, pick(rand, cities), i % 2 ? "F" : "M", base + Math.round(rand() * 30) * 1000, 2016 + Math.floor(rand() * 9), Math.round((2.5 + rand() * 2.5) * 10) / 10];
    });
  })());
  var DEPARTMENTS_CSV = csv(["dept_id", "dept_name", "manager", "budget_lakhs"], [
    [1, "Sales", "Priya Nair", 120], [2, "Engineering", "Rahul Mehta", 300], [3, "Support", "Anita Rao", 80], [4, "Data Science", "Suresh Iyer", 210], [5, "HR", "Farah Khan", 60],
  ]);

  var STUDENTS_CSV = csv(["roll_no", "name", "gender", "department", "maths", "science", "english", "attendance_pct"], (function () {
    var rand = generator(23);
    var names = ["Asha", "Ravi", "Meena", "Kiran", "Farhan", "Divya", "Gautam", "Lakshmi", "Naveen", "Pallavi", "Rakesh", "Sana", "Tarun", "Usha", "Vivek", "Yamini", "Zoya", "Bharat", "Chitra", "Deepak"];
    var depts = ["CSE", "ECE", "MECH", "CIVIL"];
    return names.map(function (name, i) {
      return ["S" + (201 + i), name, i % 3 === 0 ? "M" : (i % 2 ? "F" : "M"), pick(rand, depts), 35 + Math.floor(rand() * 65), 35 + Math.floor(rand() * 65), 40 + Math.floor(rand() * 60), 55 + Math.floor(rand() * 45)];
    });
  })());

  var datasets = [
    { id: "sales", label: "Retail sales (orders)", tables: [{ name: "sales", csv: SALES_CSV }] },
    { id: "hr", label: "Employees and departments", tables: [{ name: "employees", csv: EMPLOYEES_CSV }, { name: "departments", csv: DEPARTMENTS_CSV }] },
    { id: "students", label: "Student marks", tables: [{ name: "students", csv: STUDENTS_CSV }] },
  ];
  function tablesOf(id) { return datasets.filter(function (d) { return d.id === id; })[0].tables.map(function (t) { return { name: t.name, csv: t.csv }; }); }

  var questions = [
    {
      id: "sql-top-products", type: "sql", label: "SQL: top 5 products by revenue", title: "Top 5 Products by Revenue", difficulty: "Easy", marks: 10,
      statement: "**Scenario:** The sales manager wants to know which products bring in the most money.\n\nUsing the `sales` table, show the **5 products with the highest total sales**.\n\n- Columns: `product`, `total_sales` (sum of `sales`)\n- Highest first",
      tables: tablesOf("sales"), sqlStarter: "-- Write your query here\nSELECT *\nFROM sales\nLIMIT 10;",
      sqlSolution: "SELECT product, SUM(sales) AS total_sales\nFROM sales\nGROUP BY product\nORDER BY total_sales DESC\nLIMIT 5;", sqlOrderMatters: true,
    },
    {
      id: "sql-region-month", type: "sql", label: "SQL: orders and sales by region", title: "Region-wise Orders and Average Order Value", difficulty: "Easy", marks: 10,
      statement: "**Scenario:** Leadership is comparing regions.\n\nFrom `sales`, for each `region` show:\n\n- `region`\n- `orders` — number of orders\n- `total_sales` — sum of `sales`, rounded to 2 decimals\n- `avg_order_value` — average `sales`, rounded to 2 decimals\n\nOnly include regions with **more than 14 orders**. Order by `total_sales`, highest first.",
      tables: tablesOf("sales"), sqlStarter: "SELECT region\nFROM sales;",
      sqlSolution: "SELECT region, COUNT(*) AS orders, ROUND(SUM(sales), 2) AS total_sales, ROUND(AVG(sales), 2) AS avg_order_value\nFROM sales\nGROUP BY region\nHAVING COUNT(*) > 14\nORDER BY total_sales DESC;", sqlOrderMatters: true,
    },
    {
      id: "sql-dept-join", type: "sql", label: "SQL: department report with JOIN", title: "Department Headcount and Salary Report", difficulty: "Medium", marks: 15,
      statement: "**Scenario:** HR needs a one-page department report.\n\nJoin `employees` and `departments` and show, for every department:\n\n- `dept_name`\n- `manager`\n- `headcount` — number of employees\n- `avg_salary` — average salary rounded to the nearest whole number\n\nOrder by `avg_salary`, highest first.",
      tables: tablesOf("hr"), sqlStarter: "SELECT *\nFROM employees e\nJOIN departments d ON e.dept_id = d.dept_id\nLIMIT 5;",
      sqlSolution: "SELECT d.dept_name, d.manager, COUNT(*) AS headcount, ROUND(AVG(e.salary)) AS avg_salary\nFROM employees e\nJOIN departments d ON e.dept_id = d.dept_id\nGROUP BY d.dept_id, d.dept_name, d.manager\nORDER BY avg_salary DESC;", sqlOrderMatters: true,
    },
    {
      id: "sql-above-avg", type: "sql", label: "SQL: employees above their department average (subquery)", title: "Employees Paid Above Their Department Average", difficulty: "Hard", marks: 20,
      statement: "**Scenario:** The finance team is reviewing salaries.\n\nList employees whose `salary` is **greater than the average salary of their own department**.\n\n- Columns: `name`, `dept_name`, `salary`\n- Any order",
      tables: tablesOf("hr"), sqlStarter: "SELECT name, dept_id, salary\nFROM employees;",
      sqlSolution: "SELECT e.name, d.dept_name, e.salary\nFROM employees e\nJOIN departments d ON e.dept_id = d.dept_id\nWHERE e.salary > (SELECT AVG(salary) FROM employees x WHERE x.dept_id = e.dept_id);", sqlOrderMatters: false,
    },
    {
      id: "excel-marks", type: "excel", label: "Excel: student result sheet", title: "Student Result Sheet with Formulas", difficulty: "Easy", marks: 20,
      statement: "**Scenario:** The exam cell gave you the `students` sheet. Prepare the result sheet using **formulas** (not typed numbers):\n\n1. Column I `total` = maths + science + english for every student.\n2. Column J `percentage` = total ÷ 300 × 100, rounded to 1 decimal (`ROUND`).\n3. Column K `grade`: A if percentage ≥ 75, B if ≥ 60, C if ≥ 40, otherwise F (`IF`).\n4. Column L `eligible`: \"Yes\" if attendance ≥ 75, else \"No\".\n5. In cells N2:O6 build a summary: class average percentage, highest total, number of A grades (`COUNTIF`), number of students not eligible, and the name of the topper (`INDEX`/`MATCH` or `XLOOKUP`).",
      tables: tablesOf("students"),
      rubric: "- Total, percentage, grade, eligible columns use formulas for all 20 rows (8 marks)\n- Correct ROUND / nested IF logic (4 marks)\n- Summary block: average, max, COUNTIF, not-eligible count (5 marks)\n- Topper name found with a lookup formula, not typed (3 marks)",
    },
    {
      id: "excel-sales", type: "excel", label: "Excel: sales analysis with SUMIF/VLOOKUP", title: "Sales Analysis Workbook", difficulty: "Medium", marks: 25,
      statement: "**Scenario:** You are a junior analyst. Using the `sales` sheet:\n\n1. Add column K `gross` = quantity × unit_price.\n2. Add column L `discount_amount` = gross − sales.\n3. Add a sheet-style summary from cell N1: each region in N2:N5 with total sales next to it (`SUMIF`) and the number of orders (`COUNTIF`).\n4. Show the highest single order value and the product of that order.\n5. Write one line in N10 saying which region performs best and why.",
      tables: tablesOf("sales"),
      rubric: "- gross and discount_amount formulas filled for all rows (8 marks)\n- Region summary with SUMIF and COUNTIF (8 marks)\n- Highest order value + product via MAX and a lookup (5 marks)\n- Sensible written conclusion (4 marks)",
    },
    {
      id: "dash-sales", type: "dashboard", label: "Dashboard: regional sales performance", title: "Regional Sales Performance Dashboard", difficulty: "Medium", marks: 25,
      statement: "**Scenario:** Build a one-page dashboard for the sales head using the `sales` data.\n\nInclude at least:\n\n1. A KPI card for **total sales**.\n2. A chart of **total sales by region**.\n3. A **monthly sales trend** (line chart, group `order_date` by month).\n4. A chart showing the **share of sales by category**.\n5. The **top 5 products** by sales.\n\nIn the insights box, write 3–5 findings and one recommendation.",
      tables: tablesOf("sales"),
      rubric: "- All 5 required visuals present and correctly configured (12 marks)\n- Right chart types, clear titles, sorted where useful (5 marks)\n- Insights are backed by the charts (5 marks)\n- A practical recommendation (3 marks)",
    },
    {
      id: "dash-hr", type: "dashboard", label: "Dashboard: HR workforce overview", title: "HR Workforce Dashboard", difficulty: "Easy", marks: 20,
      statement: "**Scenario:** HR wants to understand its workforce using `employees` (dept_id 1 Sales, 2 Engineering, 3 Support, 4 Data Science, 5 HR).\n\nBuild a dashboard with:\n\n1. KPI: number of employees, and KPI: average salary.\n2. Headcount by city.\n3. Average salary by `dept_id`.\n4. A scatter plot of `rating` against `salary`.\n\nIn the insights box, say whether higher ratings go with higher salaries.",
      tables: tablesOf("hr"),
      rubric: "- Both KPIs correct (4 marks)\n- Headcount by city and avg salary by department (8 marks)\n- Scatter plot rating vs salary (4 marks)\n- Insight on rating vs salary (4 marks)",
    },
  ];

  return { datasets: datasets, questions: questions };
});
