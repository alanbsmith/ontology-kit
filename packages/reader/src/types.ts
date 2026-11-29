/**
 * Shared types for the okb file format (okb-lpg/3). The node and edge registry
 * is meta-kb/src/format.yaml; docs/FORMAT.md describes each property.
 *
 * Files can be edited by hand, so what's loaded is only *expected* to match these
 * types. The struct-well-formed rule reports what doesn't, and code that walks
 * edges should still expect ids that point nowhere (use Ontology.require).
 */

/** An untyped graph node: the meta-KB, and okb files before they're checked. */
export interface GraphNode {
  id: string;
  type: string;
  [prop: string]: any;
}

/** An edge. Anything besides from/type/to is an edge property (see OkbEdgeProps). */
export interface GraphEdge {
  from: string;
  type: string;
  to: string;
  [prop: string]: unknown;
}

export interface Manifest {
  format: string;
  currentStep: number;
  name?: string;
  created?: string;
  metaKbVersion?: string;
  /** The knowledge base's own release version (`okb release`), semver; absent until the first release. */
  version?: string;
  /** The okb version the KB was built with; `okb check` warns when the installed okb is older, and the CI workflow installs it. */
  okbVersion?: string;
}

export interface Conventions {
  classCase: string;
  slotCase: string;
  instanceCase: string | null;
  classNumber: "singular" | "plural";
  slotAffix: "none" | "has-prefix" | "of-suffix";
  /** "chosen" once the user ran `okb convention`; "default" when okb filled it in. */
  source?: "chosen" | "default";
}

export const VALUE_TYPES = ["String", "Integer", "Float", "Number", "Boolean", "Enumerated", "Instance"] as const;
export type ValueType = (typeof VALUE_TYPES)[number];
/** Value types an edge property can have: everything except links to other things. */
export type LiteralType = Exclude<ValueType, "Instance">;

/** A stored property value (Instance.values, Class.fixedValues/defaults, Slot.default). */
export type Literal = string | number | boolean;
export type StoredValue = Literal | Literal[];

export const DISPOSITIONS = ["undecided", "class", "slot", "instance", "value", "synonym", "out-of-scope"] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export const CARDINALITIES = ["single", "multiple"] as const;
export type Cardinality = (typeof CARDINALITIES)[number];

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export interface Verification {
  status: VerificationStatus;
  checkedAgainst?: string[];
  note?: string;
  /** A link (http or https) to the PR comment, issue or review thread where the reasoning happened. Never a name or a date. */
  ref?: string;
  /** Set by `okb verify --approve`: the status a person approved it from. */
  approvedAfter?: VerificationStatus;
}

/**
 * When a node was made and when something stored on it last changed: UTC to the second
 * (`2026-11-21T14:03:22Z`). Missing on nodes from files written before they existed;
 * read that as unknown, never as zero. Edges carry no stamps (see docs/FORMAT.md).
 */
export interface Stamps {
  createdAt?: string;
  updatedAt?: string;
}

/** Fields the extraction pipeline adds to nodes drafted from a document. */
export interface ExtractedFields {
  extracted?: boolean;
  verification?: Verification;
  extractionConfidence?: "verbatim" | "paraphrased" | "corrected";
  _originalDraft?: string;
}

export interface OntologyNode extends Stamps {
  type: "Ontology";
  id: string;
  name: string;
  domain: string;
  purpose: string;
  users: string[];
  maintainers: string[];
  outOfScope: string[];
  kind: "application" | "terminological";
  reuseReviewed: boolean;
  conventions?: Conventions;
}

export interface CompetencyQuestionNode extends Stamps {
  type: "CompetencyQuestion";
  id: string;
  text: string;
  status?: "draft" | "answerable";
  /** The stored expected answer (`okb cq answer`): a declarative query, the names it should return, and how strictly to compare. */
  answer?: { query: Record<string, unknown>; expect: string[]; match?: "exact" | "includes" };
}

export interface TermNode extends Stamps {
  type: "Term";
  id: string;
  text: string;
  disposition?: Disposition;
  note?: string;
}

export interface ReusedOntologyNode extends Stamps {
  type: "ReusedOntology";
  id: string;
  name: string;
  url?: string;
  decision: "reuse" | "adapt" | "reference" | "rejected";
  notes?: string;
}

/** A class's restriction of an inherited slot (Ontology 101's facet overrides). */
export interface FacetOverride {
  allowedValues?: Literal[];
  minCardinality?: number;
  maxCardinality?: number;
  range?: string[];
}

export interface ClassNode extends ExtractedFields, Stamps {
  type: "Class";
  id: string;
  name: string;
  /** Names this had before `okb rename`, oldest first. Identity is the id; this is for people and for mapping old queries. */
  formerNames?: string[];
  description?: string;
  synonyms?: string[];
  abstract?: boolean;
  terminological?: boolean;
  /** Property values every member has. Relationship values are edges from the class. */
  fixedValues?: Record<string, StoredValue>;
  /** Starting values for new instances; they can change them. */
  defaults?: Record<string, StoredValue>;
  facetOverrides?: Record<string, FacetOverride>;
}

export interface EdgePropertyDecl {
  name: string;
  valueType: LiteralType;
  allowedValues?: string[];
  required?: boolean;
  description?: string;
}

export interface SlotNode extends ExtractedFields, Stamps {
  type: "Slot";
  id: string;
  name: string;
  /** Names this had before `okb rename`, oldest first. Identity is the id; this is for people and for mapping old queries. */
  formerNames?: string[];
  description?: string;
  /** "Instance" makes the slot a relationship (see RelationshipSlot). Missing until declared. */
  valueType?: ValueType;
  allowedValues?: string[];
  cardinality?: Cardinality;
  minCardinality?: number;
  maxCardinality?: number;
  default?: StoredValue;
  /** Relationships only: the edge type its values are stored as (maker -> MAKER). */
  relType?: string;
  /** Relationships only: edge types this slot's links were stored as before a rename, oldest first. Old Cypher queries use these. */
  formerRelTypes?: string[];
  /** Relationships only: properties its edges can carry. */
  edgeProperties?: EdgePropertyDecl[];
  /** The slot applies to every Rule (qualifier values in Rule.values). Rules have no classes and no inheritance. */
  appliesToRules?: boolean;
}

/** A slot whose values link to other things; they're stored as edges of type relType. */
export type RelationshipSlot = SlotNode & { valueType: "Instance"; relType: string };

export interface InstanceNode extends ExtractedFields, Stamps {
  type: "Instance";
  id: string;
  name: string;
  /** Names this had before `okb rename`, oldest first. Identity is the id; this is for people and for mapping old queries. */
  formerNames?: string[];
  description?: string;
  /** Property values only; relationship values are edges. */
  values?: Record<string, StoredValue>;
}

export interface DesignDecisionNode extends ExtractedFields, Stamps {
  type: "DesignDecision";
  id: string;
  title: string;
  decision: string;
  question?: string;
  rationale?: string;
  alternatives?: string[];
  /** Rule keys this decision explains (waives, for warnings and hints). */
  metaRules?: string[];
  date: string;
}

export interface SourceNode extends Stamps {
  type: "Source";
  id: string;
  title: string;
  localPath?: string;
  format?: "markdown" | "pdf" | "text";
  url?: string;
  repoUrl?: string;
  /** Markdown frontmatter. */
  meta?: Record<string, unknown>;
  /**
   * The quotable blocks the KB last saw, one record per block (`okb source add`, `okb source refresh --all --record`).
   * `okb source refresh --all` compares the file with it to list new, changed and removed blocks.
   */
  blocks?: SourceBlock[];
}

/** One quotable block of a markdown source: a hash of its text and enough to find it and pair it with an edited version. */
export interface SourceBlock {
  /** SHA-256 (hex) of the block's plain text with layout, case and punctuation folded away. */
  hash: string;
  kind: string;
  headingPath: string[];
  /** A table row's first cell. */
  rowKey?: string;
  /** The first 120 characters of the block's text. */
  preview: string;
}

export interface SourceLocationNode extends Stamps {
  type: "SourceLocation";
  id: string;
  quote: string;
  locator?: string;
  headingPath?: string[];
  startLine?: number;
  endLine?: number;
  lines?: string;
  blockKind?: string;
  sourceLink?: string;
  pageLink?: string;
  page?: number | string;
}

export const MODALITIES = ["MUST", "MUST_NOT", "SHOULD", "SHOULD_NOT", "MAY"] as const;
export const VERIFICATION_STATUSES = ["SUPPORTED", "OVERREACH", "UNSUPPORTED"] as const;
export type Modality = (typeof MODALITIES)[number];

/**
 * A domain rule: a requirement on any implementation, extracted from documentation
 * (docs/EXTRACTION-PIPELINE.md) or written by the ontology's owner.
 */
export interface RuleNode extends ExtractedFields, Stamps {
  type: "Rule";
  id: string;
  name: string;
  modality: Modality;
  statement: string;
  /** Written by the ontology owner, not extracted. It still cites a quote and gets verified. */
  authored?: boolean;
  /** Qualifier values for property slots that apply to Rules (Slot.appliesToRules), e.g. condition. Each rule states its own; nothing is inherited through REFINES. */
  values?: Record<string, StoredValue>;
}

export type OkbNode =
  | OntologyNode
  | CompetencyQuestionNode
  | TermNode
  | ReusedOntologyNode
  | ClassNode
  | SlotNode
  | InstanceNode
  | DesignDecisionNode
  | SourceNode
  | SourceLocationNode
  | RuleNode;

export type NodeType = OkbNode["type"];
export type NodeOf<T extends NodeType> = Extract<OkbNode, { type: T }>;

export interface Facets {
  valueType?: ValueType;
  allowedValues: Literal[] | null;
  min: number;
  max: number | null;
  range: string[];
  overriddenBy: string[];
}
