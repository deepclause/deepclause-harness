---
name: budget-portfolio
description: Solve a maximum-value selection under a budget with CLP and explain the choice.
---
# Budget portfolio (CLP)

Workflow **Budget portfolio (CLP)** takes up to 20 items with integer `cost` and
`value`, an optional `mandatory` flag, and a `Budget`. A `clpfd` model selects the
maximum-value feasible set; the model then explains it.

- Costs and values are integers in the same unit; `Currency` is only a label.
- Mandatory items are always included. If their total exceeds the budget, the
  workflow fails with that fact instead of proposing an invalid plan.
- Every number in the report comes from the solver. The model may not invent
  prices, percentages or new options, and it must not give investment advice.
- Input is an inline JSON array or a workspace-relative `.json` path.
