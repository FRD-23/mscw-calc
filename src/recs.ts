// Gear priorities per class, summarised in our own words from NiaDB / MeowDB
// class guides (each entry links the exact page it came from). Re-check after
// big patches: the "updated" date is the guide's own date when we read it.

import { T } from "./engine";
import type { Text } from "./engine";

export interface ClassRec {
  jobId: number;
  title: string;
  source: string;
  updated: string;
  ap: Text;
  weapons: Text;
  scrolls: Text;
  extra: Text;
}

export const RECS: ClassRec[] = [
  {
    jobId: 110, title: "Fighter", source: "https://meowdb.com/msclassic/guides/fighter-class-guide", updated: "2026-12-14",
    ap: T("Chỉ cộng DEX vừa đủ yêu cầu vũ khí kế tiếp, còn lại dồn STR.", "Add DEX only up to the next weapon's requirement; everything else into STR."),
    weapons: T("Kiếm hoặc rìu. Rìu damage trung bình cao hơn, kiếm ổn định hơn và có thêm Accuracy từ Sword Mastery. Mốc vũ khí ở lv 30, 40 và 50.", "Sword or axe. Axes hit harder on average; swords are steadier and Sword Mastery adds Accuracy. Weapon steps at lv 30, 40 and 50."),
    scrolls: T("Găng: sớ Attack thay vì Crit Rate. Khiên: sớ DEF.", "Gloves: Attack scrolls rather than Crit Rate. Shield: DEF scrolls."),
    extra: T("Giữ Accuracy theo kịp quái. Áo choàng Icarus (lv 46) và Napoleon (lv 50) có cộng ACC.", "Keep Accuracy up with your monsters. Icarus (lv 46) and Napoleon (lv 50) capes add ACC."),
  },
  {
    jobId: 120, title: "Page", source: "https://meowdb.com/msclassic/guides/page-class-guide", updated: "2026-10-23",
    ap: T("Dồn STR, chỉ cộng DEX tới yêu cầu vũ khí (ví dụ Gigantic Sledge lv 70 cần 70 DEX).", "STR, with DEX only to weapon requirements (e.g. the lv 70 Gigantic Sledge needs 70 DEX)."),
    weapons: T("Chùy 1 tay (đi kèm khiên) hoặc chùy 2 tay (damage cao hơn). Có mốc từ lv 30 tới lv 70.", "One-handed blunt with a shield, or two-handed blunt for more damage. Steps from lv 30 to lv 70."),
    scrolls: T("Sớ Attack cho vũ khí và găng (găng: Attack hơn Crit Rate). Khiên: sớ DEF.", "Attack scrolls on weapon and gloves (gloves: Attack over Crit Rate). Shield: DEF scrolls."),
    extra: T("Guide này viết trước patch 9/12 (chùy 1 tay đã được tăng hệ số).", "This guide predates the Dec 9 patch (one-handed blunts got a higher multiplier)."),
  },
  {
    jobId: 130, title: "Spearman", source: "https://meowdb.com/msclassic/guides/spearman-class-guide", updated: "2026-12-14",
    ap: T("Chỉ cộng DEX tới yêu cầu vũ khí (thường bằng level vũ khí), còn lại dồn STR.", "DEX only to the weapon requirement (usually the weapon's level); the rest into STR."),
    weapons: T("Thương hoặc giáo (polearm). Mốc ở lv 30, 35–40, 45 và 50.", "Spear or polearm. Steps at lv 30, 35–40, 45 and 50."),
    scrolls: T("Găng: Attack thay vì Crit Rate, vì W.ATK tăng cả những lần roll thấp nhất.", "Gloves: Attack rather than Crit Rate, because W.ATK raises even your lowest rolls."),
    extra: T("Giữ tỉ lệ trúng 100% với quái đang farm.", "Keep a 100% hit rate on the monsters you farm."),
  },
  {
    jobId: 210, title: "F/P Wizard", source: "https://meowdb.com/msclassic/guides/fp-wizard-class-guide", updated: "2026-12-14",
    ap: T("Dồn INT, chỉ cộng LUK khi sắp đeo đũa/gậy/khiên cần LUK.", "INT; add LUK only when a wand, staff or shield you are about to wear needs it."),
    weapons: T("Đũa (wand) theo mốc lv 30, 35, 40, 50, 55. Guide khuyên bỏ qua Arc Staff lv 45.", "Wands at lv 30, 35, 40, 50, 55. The guide suggests skipping the lv 45 Arc Staff."),
    scrolls: T("Găng: Magic Attack thay vì Crit Rate. W.ATK không tăng damage phép.", "Gloves: Magic Attack rather than Crit Rate. W.ATK does nothing for spells."),
    extra: T("Tắt Magic Guard khi farm để đỡ tốn MP.", "Turn Magic Guard off while farming to save MP."),
  },
  {
    jobId: 220, title: "I/L Wizard", source: "https://meowdb.com/msclassic/guides/il-wizard-class-guide", updated: "2026-10-25",
    ap: T("Dồn INT, chỉ cộng LUK tới yêu cầu đũa/gậy/khiên.", "INT, with LUK only to wand, staff or shield requirements."),
    weapons: T("Chọn món có M.ATK cao nhất đeo được, từ lv 30 tới lv 70.", "Wear the highest M.ATK you can, from lv 30 to lv 70."),
    scrolls: T("Găng: Magic Attack thay vì Crit Rate.", "Gloves: Magic Attack rather than Crit Rate."),
    extra: T("Guide này viết trước patch 9/12 (Cold Beam đã được tăng damage).", "This guide predates the Dec 9 patch (Cold Beam got stronger)."),
  },
  {
    jobId: 230, title: "Cleric", source: "https://meowdb.com/msclassic/guides/cleric-class-guide", updated: "2026-12-19",
    ap: T("Chỉ cộng LUK tới yêu cầu đũa/khiên kế tiếp, còn lại dồn INT.", "LUK only to the next wand or shield requirement; the rest into INT."),
    weapons: T("Đũa theo mốc lv 30, 35, 40, 50, 55, bỏ qua Arc Staff. Có lựa chọn đồ cộng LUK để khỏi cộng LUK.", "Wands at lv 30, 35, 40, 50, 55, skipping Arc Staff. LUK gear can replace LUK points."),
    scrolls: T("Găng: Magic Attack thay vì Crit Rate.", "Gloves: Magic Attack rather than Crit Rate."),
    extra: T("Dùng Heal thay cho bình máu.", "Use Heal instead of potions."),
  },
  {
    jobId: 310, title: "Hunter", source: "https://meowdb.com/msclassic/guides/hunter-class-guide", updated: "2026-12-16",
    ap: T("Chỉ cộng STR tới yêu cầu cung kế tiếp, còn lại dồn DEX.", "STR only to the next bow's requirement; the rest into DEX."),
    weapons: T("Cung theo mốc lv 30, 35, 40, 45, 50. Cung lv 50 dùng được tới lv 70.", "Bows at lv 30, 35, 40, 45, 50. The lv 50 bow lasts to lv 70."),
    scrolls: T("Găng: Attack thay vì Crit Rate, ở mọi cấp sớ.", "Gloves: Attack rather than Crit Rate, at every scroll tier."),
    extra: T("Hunter hiếm khi thiếu Accuracy trừ khi đánh quái cao hơn nhiều level.", "Hunters rarely lack Accuracy unless the monster is many levels higher."),
  },
  {
    jobId: 320, title: "Crossbowman", source: "https://meowdb.com/msclassic/guides/crossbowman-class-guide", updated: "2026-10-23",
    ap: T("Chỉ cộng STR tới yêu cầu nỏ kế tiếp (thường = level − 10), còn lại dồn DEX.", "STR only to the next crossbow's requirement (usually level − 10); the rest into DEX."),
    weapons: T("Nỏ theo mốc lv 30, 40, 50, 60, 70.", "Crossbows at lv 30, 40, 50, 60, 70."),
    scrolls: T("Găng: Attack thay vì Crit Rate.", "Gloves: Attack rather than Crit Rate."),
    extra: T("Guide này viết trước patch 9/12 (hệ số nỏ đã lên 2.7). Guide không nói về sớ DEX.", "This guide predates the Dec 9 patch (crossbow multiplier is now 2.7). It does not cover DEX scrolls."),
  },
  {
    jobId: 410, title: "Assassin", source: "https://meowdb.com/msclassic/guides/assassin-class-guide", updated: "2026-12-16",
    ap: T("Chỉ cộng DEX tới yêu cầu vuốt (bằng level vuốt), còn lại dồn LUK.", "DEX only to the claw requirement (the claw's level); the rest into LUK."),
    weapons: T("Vuốt theo mốc lv 30, 35, 50 (vuốt lv 50 dùng tới lv 70). Phi tiêu: mua loại tốt nhất sau khi đã lo xong vuốt, giáp và bình.", "Claws at lv 30, 35, 50 (the lv 50 claw lasts to lv 70). Stars: buy the best only after claw, armour and potions."),
    scrolls: T("Thứ tự: Attack (vuốt, găng) → LUK (áo choàng, overall, bông tai) → Accuracy khi còn đánh trượt.", "Order: Attack (claw, gloves) → LUK (cape, overall, earrings) → Accuracy while you still miss."),
    extra: T("Level cộng Accuracy nhiều hơn 1 điểm DEX.", "A level gives more Accuracy than a point of DEX."),
  },
  {
    jobId: 420, title: "Bandit", source: "https://meowdb.com/msclassic/guides/bandit-class-guide", updated: "2026-12-14",
    ap: T("Chỉ cộng DEX hoặc STR theo yêu cầu dao găm và giáp, còn lại dồn LUK.", "DEX or STR only as dagger and armour require; the rest into LUK."),
    weapons: T("Có hai nhánh dao găm (cần DEX hoặc cần STR). Guide không còn ưu tiên nhánh nào.", "Two dagger lines (DEX-based or STR-based). The guide no longer prefers either."),
    scrolls: T("Găng: Attack thay vì Crit Rate. LUK: dùng overall nữ lv 35 nhiều slot với sớ LUK. Áo trên/dưới không nhận sớ LUK.", "Gloves: Attack rather than Crit Rate. LUK: the many-slot female lv 35 overall with LUK scrolls. Tops and bottoms take no LUK scrolls."),
    extra: T("Khiên: sớ WDEF tăng cả WDEF lẫn tỉ lệ đỡ đòn.", "Shield: WDEF scrolls raise both WDEF and block rate."),
  },
];

export const JOB1_GUIDES: Array<{ title: string; url: string }> = [
  { title: "Warrior (lv 1–30)", url: "https://meowdb.com/msclassic/guides/warrior-class-guide" },
  { title: "Magician (lv 1–30)", url: "https://meowdb.com/msclassic/guides/magician-class-guide" },
  { title: "Bowman (lv 1–30)", url: "https://meowdb.com/msclassic/guides/bowman-class-guide" },
  { title: "Thief (lv 1–30)", url: "https://meowdb.com/msclassic/guides/thief-class-guide" },
];
