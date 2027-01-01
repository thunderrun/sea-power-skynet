export type Scenario={id:string;title:string;group:string;description:string};
export type ScenarioBriefing=Scenario & {briefing:string};
export type ScenarioLaunchState={title:string;phase:'starting'|'loading'|'failed';error?:string};
