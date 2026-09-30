import type { ComponentType } from "react";
import { MembersMock } from "./mocks/MembersMock";
import { UploadsMock } from "./mocks/UploadsMock";
import { ChatMock } from "./mocks/ChatMock";
import { IsolationMock } from "./mocks/IsolationMock";

export type SlideDef = {
  id: string;
  title: string;
  desc: string;
  Mock: ComponentType;
};

export const SLIDES: SlideDef[] = [
  {
    id: "members",
    title: "家庭多成员建档",
    desc: "为每位家人建立独立健康档案：一次登录，全家人的报告、化验单、就诊记录各归其位。按成员分组管理，资料井井有条，随时补充随时可查。",
    Mock: MembersMock,
  },
  {
    id: "upload",
    title: "上传医疗资料",
    desc: "PDF、图片、HEIC 直接上传，浏览器端即时生成缩略图。后台异步解析与索引，支持批量下载与批量重新解析，解析进度实时可见。",
    Mock: UploadsMock,
  },
  {
    id: "chat",
    title: "AI 有引用可溯源问答",
    desc: "结合该成员的资料问答：每个结论都带原文引用，点开即可定位出处。自动还原指标趋势、识别偏高偏低异常，回答可信、可查、可复核。",
    Mock: ChatMock,
  },
  {
    id: "isolation",
    title: "成员隔离与隐私安全",
    desc: "四道隔离防线贯穿路由、访问守卫、检索双过滤与 Prompt 声明。成员之间数据互不可见，宁可报错也不串档——隐私是设计的第一性约束。",
    Mock: IsolationMock,
  },
];
