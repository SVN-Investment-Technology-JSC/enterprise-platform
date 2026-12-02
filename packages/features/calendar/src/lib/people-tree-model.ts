/** Cây đơn vị và người: dùng chung với Chat, nằm ở shared-ui (`org-people-tree-model`). Tệp này giữ đường dẫn import cũ của Lịch. */
export {
  allUnitIds,
  buildPeopleIndex,
  expandedForSelection,
  filterPeople,
  filterUnits,
  matchesPerson,
  togglePerson,
  toggleUnit,
  unitCheckState,
  unitUserIds,
  type PeopleIndex,
  type TreePerson,
  type TreeUnit,
  type UnitCheckState,
} from '@enterprise-platform/shared-ui';
