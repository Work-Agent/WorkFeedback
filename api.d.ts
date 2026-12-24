export interface PluginApi {
  commands: {
    "feedback-board.saveShot": { input: { "name"?: string; "mime"?: string; "data": string; }; output: unknown };
    "feedback-board.submit": { input: { "type"?: "需求建议" | "使用BUG" | "使用咨询" | "其他"; "text": string; "name"?: string; "dept"?: string; "shot"?: string; "shots"?: string; "savedShots"?: string; }; output: unknown };
    "feedback-board.list": { input: { "limit"?: number; }; output: unknown };
    "feedback-board.feed": { input: { "limit"?: number; "refresh"?: boolean; }; output: unknown };
    "feedback-board.setState": { input: { "key": string; "status"?: "todo" | "doing" | "done"; }; output: unknown };
    "feedback-board.probe": { input: Record<string, never>; output: unknown };
    "feedback-board.notifyTest": { input: Record<string, never>; output: unknown };
    "feedback-board.transcribe": { input: { "audio": string; "mime"?: string; "lang"?: string; }; output: unknown };
    "feedback-board.configure": { input: { "endpoint"?: string; "token"?: string; "clearToken"?: boolean; "asrEndpoint"?: string; "asrModel"?: string; "asrToken"?: string; "clearAsrToken"?: boolean; "profileName"?: string; "profileDept"?: string; "dtAppKey"?: string; "dtAppSecret"?: string; "clearDtSecret"?: boolean; "dtBaseId"?: string; "dtSheet"?: string; "dtOperatorId"?: string; "dtDeptId"?: string; "dtVersion"?: string; "dtPluginName"?: string; "dtAppendEnv"?: boolean; "dtWebhook"?: string; "clearDtWebhook"?: boolean; }; output: unknown };
    "feedback-board.state": { input: Record<string, never>; output: unknown };
    "feedback-board.authStatus": { input: Record<string, never>; output: unknown };
    "feedback-board.authStart": { input: Record<string, never>; output: unknown };
    "feedback-board.authLogout": { input: Record<string, never>; output: unknown };
  };
}
