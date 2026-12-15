using System;

namespace MyProject
{
    /// <summary>
    /// 全局数值配置。
    /// 文档里的 &lt;linkfield name="MyProject.GameConfig.MaxHp" /&gt; 通过全限定名关联到这里，
    /// 改数值时只替换等号右边的字面量，其它内容一个字节都不动。
    /// </summary>
    public class GameConfig
    {
        // 角色初始最大生命
        public const int MaxHp = 100;

        // 是否启用新的战斗系统
        public static bool Enabled = true;

        // 默认武器图标（相对项目根）
        public const string Icon = "sword";

        // 同一行声明多个字段：文档要能精确落到目标字段的字面量
        public static int StartGold = 50, StartLevel = 1;

        // 由其它字段算出来的值：初始值是表达式，文档里会标为只读
        public static int MaxMp = MaxHp / 2;

        // 枚举成员作为初始值
        public DamageType DefaultDamage = DamageType.Physical;

        public void Reset()
        {
            var note = "这里的分号 ; 和花括号 } 都不应该影响解析";
            Console.WriteLine(note);
        }
    }

    public enum DamageType
    {
        Physical,
        Fire,
        Ice
    }
}
