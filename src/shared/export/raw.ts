/** 原始数字字面量标记：只在序列化阶段展开，绝不当成字符串加引号 */
export class RawNumber {
  constructor(readonly text: string) {}
  toString(): string {
    return this.text
  }
}
