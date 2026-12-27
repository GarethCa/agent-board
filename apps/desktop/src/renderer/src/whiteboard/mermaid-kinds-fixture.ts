// For tests: a small diagram of every kind the app's Mermaid draws, by the name Mermaid gives the kind.
// mermaid-source.test.ts fails when Mermaid learns a kind that isn't here; the browser test draws each one.
export const MERMAID_KINDS: Record<string, string> = {
  agentflow: `agentflow-beta TB
  flow reviewer["Review Agent"]
    changes["Gather changes"]@{ shape: input }
    lint["run_linter"]@{ shape: tool }
    ok["Clean?"]@{ shape: decision }
    changes --> lint --> ok
  end`,
  architecture: `architecture-beta
  group api(cloud)[API]
  service db(database)[Database] in api
  service server(server)[Server] in api
  db:L -- R:server`,
  block: `block-beta
  columns 2
  a["A"] b(("B"))
  a --> b`,
  c4: `C4Context
  title Banking
  Person(customer, "Customer", "Has an account")
  System(bank, "Bank", "Keeps accounts")
  Rel(customer, bank, "Uses")`,
  class: `classDiagram
  class Order {
    +UUID id
    +total() Money
  }
  Order "1" *-- "1..*" Line : holds
  Base <|-- Order
  note for Order "kept"`,
  classDiagram: `classDiagram-v2
  Order "1" *-- "1..*" Line : holds`,
  cynefin: `cynefin-beta
  title Incident
  complex
    "Find the cause"
  clear
    "Restart it"
  chaotic
    "Page on-call"`,
  er: `erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER {
    string id PK
    date placed
  }`,
  eventmodeling: `eventmodeling

tf 01 ui CartUI
tf 02 cmd AddItem
tf 03 evt ItemAdded`,
  flowchart: `graph TD
  A[Start] -->|goes| B{Is it?}
  B --> C[(Store)]
  B -.-> D((End))`,
  'flowchart-elk': `flowchart-elk TD
  A --> B`,
  'flowchart-v2': `flowchart TD
  subgraph one [One]
    A@{ shape: doc, label: "Doc" } ==> B>Flag]
  end
  B --o C
  classDef loud fill:#f96,stroke:#333
  class C loud
  click C "https://example.com" "Tip"`,
  gantt: `gantt
  title Plan
  dateFormat YYYY-MM-DD
  section Build
    First :done, a, 2026-01-01, 3d
    Second :crit, after a, 2d
    Out :milestone, 2026-01-08, 0d`,
  gitGraph: `gitGraph
  commit
  branch feature
  commit id: "work" tag: "v1"
  checkout main
  merge feature`,
  ishikawa: `ishikawa-beta
  Blurry photo
  Process
    Out of focus
  User
    Shaky hands`,
  journey: `journey
  title My day
  section Work
    Make tea: 5: Me
    Do work: 1: Me, Cat`,
  kanban: `kanban
  todo[To do]
    one[First task]@{ assigned: "Me", priority: "High" }
  done[Done]
    two[Second task]`,
  mindmap: `mindmap
  root((Plan))
    One
      Deeper
    [Two]
    )Three(`,
  packet: `packet-beta
0-15: "Source port"
16-31: "Destination port"
32-63: "Sequence number"`,
  pie: `pie title Pets
  "Cats" : 3
  "Dogs" : 5`,
  quadrantChart: `quadrantChart
  title Reach
  x-axis Low --> High
  y-axis Small --> Big
  quadrant-1 Do
  First: [0.3, 0.6]
  Second: [0.7, 0.8]`,
  radar: `radar-beta
  axis m["Maths"], s["Science"], e["English"]
  curve a["Alice"]{85, 90, 80}
  max 100`,
  railroad: `railroad-beta
title "Digits"
digits = oneOrMore(choice(terminal("0"), terminal("1"))) ;`,
  railroadAbnf: `railroad-abnf-beta
title "Phone"
phone = [ "+" code ] 1*DIGIT ;
code = 1*DIGIT ;`,
  railroadEbnf: `railroad-ebnf-beta
title "Digit"
digit = "0" | "1" ;`,
  railroadPeg: `railroad-peg-beta
title "Sum"
Sum <- Digit ("+" Digit)* ;
Digit <- "0" / "1" ;`,
  requirement: `requirementDiagram
  requirement login {
    id: 1
    text: People log in
    risk: high
    verifymethod: test
  }
  element page {
    type: page
  }
  page - satisfies -> login`,
  sankey: `sankey-beta
Sun,Heat,10
Sun,Power,5
Power,Light,5`,
  sequence: `sequenceDiagram
  autonumber
  actor A
  participant B@{ "type" : "database" }
  A->>+B: ask
  Note over A,B: they talk
  loop often
    B--x-A: answer
  end
  rect rgb(200, 220, 255)
    A-)B: later
  end`,
  state: `stateDiagram
  [*] --> Idle
  Idle --> [*]`,
  stateDiagram: `stateDiagram-v2
  [*] --> Idle
  state Busy {
    [*] --> Working
  }
  Idle --> Busy : go
  state pick <<choice>>
  Busy --> pick
  note right of Idle : waits`,
  swimlane: `swimlane-beta LR
  subgraph Customer
    Pay[Pay]
  end
  subgraph Warehouse
    Ship[Ship order]
  end
  Pay --> Ship`,
  timeline: `timeline
  title Launches
  section Early
    2025 : First : Second
  section Late
    2026 : Third`,
  treemap: `treemap-beta
"First"
    "One": 10
    "Two": 20
"Second"
    "Three": 15`,
  treeView: `treeView-beta
├── src/
│   ├── index.ts
│   └── utils.ts
└── README.md`,
  usecase: `usecase-beta
direction LR
actor Customer("Customer")
systemBoundary "Orders"
  Checkout("Place order")
end
Customer --> Checkout`,
  venn: `venn-beta
  title Good
  set Wanted
  set Possible
  union Wanted,Possible["Buildable"]`,
  wardley: `wardley-beta
title Tea
anchor Business [0.95, 0.63]
component Tea [0.63, 0.81]
component Kettle [0.43, 0.35]
Business -> Tea
Tea -> Kettle
evolve Kettle 0.62`,
  xychart: `xychart-beta
  title "Sales"
  x-axis [jan, feb, mar]
  y-axis "Sold" 0 --> 10
  bar [3, 6, 9]
  line [2, 5, 8]`,
};
