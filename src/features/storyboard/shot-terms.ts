/**
 * 镜头编辑器右键选择器里的常用写法：景别、拍摄角度和运镜。
 * insert 是插入到光标处的文字，与分镜模板要求的写法一致；hint 显示在悬浮说明里。
 */

export interface ShotTerm {
  label: string;
  insert: string;
  hint: string;
}

export interface ShotTermGroup {
  id: string;
  label: string;
  terms: ShotTerm[];
}

export const SHOT_TERM_GROUPS: ShotTermGroup[] = [
  {
    id: 'size',
    label: '景别',
    terms: [
      { label: '大远景', insert: '大远景，', hint: '交代大环境，角色在画面里很小' },
      { label: '远景', insert: '远景，', hint: '看清地点全貌，角色占画面一小部分' },
      { label: '全景', insert: '全景，', hint: '角色全身入画，带上周围环境' },
      { label: '中景', insert: '中景，', hint: '角色膝盖或腰部以上，看清动作' },
      { label: '近景', insert: '近景，', hint: '角色胸部以上，看清表情' },
      { label: '特写', insert: '特写，', hint: '一张脸或一个物体占满画面' },
      { label: '大特写', insert: '大特写，', hint: '眼睛、手、道具等局部细节' },
    ],
  },
  {
    id: 'angle',
    label: '角度',
    terms: [
      { label: '平视', insert: '平视，', hint: '镜头和角色眼睛同高' },
      { label: '侧面平视', insert: '侧面平视，', hint: '从侧面看，适合横向追逐' },
      { label: '俯拍', insert: '俯拍，', hint: '从上往下拍，角色显得渺小' },
      { label: '仰拍', insert: '仰拍，', hint: '从下往上拍，角色显得高大' },
      { label: '正面', insert: '正面，', hint: '角色正对镜头' },
      { label: '背面', insert: '背面，', hint: '从角色身后拍，看向角色看的方向' },
      { label: '过肩', insert: '过肩镜头，', hint: '越过一个角色的肩膀拍另一个角色' },
    ],
  },
  {
    id: 'movement',
    label: '运镜',
    terms: [
      { label: '固定', insert: '镜头固定，', hint: '机位不动，动作在画面里完成' },
      { label: '推近', insert: '镜头缓慢推近，', hint: '从大景别推到小景别，强调主体' },
      { label: '拉远', insert: '镜头拉远，', hint: '从小景别拉到大景别，露出环境或新角色' },
      { label: '左摇', insert: '镜头向左摇，', hint: '机位不动，镜头转向左边' },
      { label: '右摇', insert: '镜头向右摇，', hint: '机位不动，镜头转向右边' },
      { label: '横移', insert: '镜头向右横移，', hint: '机位平行移动，跟着横向动作' },
      { label: '跟拍', insert: '镜头向右跟拍，', hint: '跟着奔跑的角色一起移动' },
      { label: '升', insert: '镜头上升，', hint: '机位升高，看到更大的范围' },
      { label: '降', insert: '镜头下降，', hint: '机位降低，落到角色身上' },
      { label: '环绕', insert: '镜头环绕角色，', hint: '绕着主体转，展示四周' },
      { label: '甩镜', insert: '镜头快速甩向右侧，', hint: '快速甩动转到新主体，节奏紧张' },
      { label: '手持晃动', insert: '手持镜头轻微晃动，', hint: '轻微晃动，营造慌乱感' },
    ],
  },
];
