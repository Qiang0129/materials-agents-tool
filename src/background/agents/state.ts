import { Annotation, messagesStateReducer } from "@langchain/langgraph/web";
import type { BaseMessage } from "@langchain/core/messages";
import type {
  AgentActionCard,
  AuthStatusResult,
  ChatImageAttachment,
  DatasetCandidate,
  FileInspectionReport,
  PageStateSnapshot,
  TransformSourcePayload,
  UploadTaskSnapshot,
  WorkflowStage
} from "../../shared/constants.js";
import type { DatasetDesignDraftIR } from "../../shared/dataset-builder.js";
import type { TemplateDesignDraftIR } from "../../shared/template-builder.js";

export type SupervisorIntent =
  | "analyze_file"
  | "dataset_filled"
  | "batch_switched"
  | "diagnose_upload"
  | "transform_data"
  | "template_tools"
  | "design_template"
  | "design_dataset"
  | "manage_assets"
  | "user_chat";

export const UploadGraphAnnotation = Annotation.Root({
  messages: Annotation<BaseMessage[]>({
    reducer: messagesStateReducer,
    default: () => []
  }),
  intent: Annotation<SupervisorIntent>({
    reducer: (_prev, next) => next,
    default: () => "user_chat"
  }),
  userPrompt: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => ""
  }),
  userImages: Annotation<ChatImageAttachment[]>({
    reducer: (_prev, next) => next,
    default: () => []
  }),
  fileReport: Annotation<FileInspectionReport | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  pageState: Annotation<PageStateSnapshot | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  authStatus: Annotation<AuthStatusResult | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  candidates: Annotation<DatasetCandidate[]>({
    reducer: (_prev, next) => next,
    default: () => []
  }),
  selectedCandidate: Annotation<DatasetCandidate | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  sampleMode: Annotation<"0" | "1">({
    reducer: (_prev, next) => next,
    default: () => "0"
  }),
  uploadTask: Annotation<UploadTaskSnapshot | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  transformSource: Annotation<TransformSourcePayload | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  activeTemplateDraft: Annotation<TemplateDesignDraftIR | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  activeDatasetDraft: Annotation<DatasetDesignDraftIR | null>({
    reducer: (_prev, next) => next,
    default: () => null
  }),
  stage: Annotation<WorkflowStage>({
    reducer: (_prev, next) => next,
    default: () => "idle"
  }),
  cards: Annotation<AgentActionCard[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => []
  }),
  trace: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => []
  }),
  thinking: Annotation<string>({
    reducer: (prev, next) => (next ? (prev ? `${prev}\n\n${next}` : next) : prev),
    default: () => ""
  }),
  thinkingDurationMs: Annotation<number>({
    reducer: (prev, next) => prev + (next || 0),
    default: () => 0
  }),
  activeAgent: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => "Supervisor"
  }),
  finalReply: Annotation<string>({
    reducer: (_prev, next) => next,
    default: () => ""
  })
});

export type UploadGraphState = typeof UploadGraphAnnotation.State;
export type UploadGraphUpdate = typeof UploadGraphAnnotation.Update;
