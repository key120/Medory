import type { ComponentType } from "react";
import { MembersMock } from "./mocks/MembersMock";
import { UploadsMock } from "./mocks/UploadsMock";
import { TrendsMock } from "./mocks/TrendsMock";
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
    desc: "为每位家人建立独立健康档案，成员之间互不可见，资料井井有条。",
    Mock: MembersMock,
  },
  {
    id: "upload",
    title: "上传医疗资料",
    desc: "PDF / 图片 / HEIC 直接上传，后台异步解析与索引，缩略图即时预览。",
    Mock: UploadsMock,
  },
  {
    id: "trends",
    title: "指标趋势与异常识别",
    desc: "自动识别偏高偏低指标，结合就诊时间还原趋势，异常一目了然。",
    Mock: TrendsMock,
  },
  {
    id: "chat",
    title: "AI 有引用可溯源问答",
    desc: "结合该成员资料问答，每个结论带原文引用，点开即可定位出处。",
    Mock: ChatMock,
  },
  {
    id: "isolation",
    title: "成员隔离与隐私安全",
    desc: "四道隔离防线贯穿路由、检索、模型、UI，宁可报错也不串档。",
    Mock: IsolationMock,
  },
];
