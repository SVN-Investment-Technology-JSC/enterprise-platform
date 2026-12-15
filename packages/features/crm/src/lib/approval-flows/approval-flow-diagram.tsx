'use client';

import type { ApprovalFlowDecisionNode, ApprovalFlowKind, ApprovalFlowSpec, ApprovalFlowStepNode } from '@enterprise-platform/contracts-crm';
import { Check, GitBranch, Play, Plus } from 'lucide-react';
import { canInsertDecision, canInsertStep, describeApprovers, describeBranch, numberSteps, type StepSlot } from './approval-flow.model';
import local from './approval-flows.module.scss';

export type DiagramTarget =
  | { readonly kind: 'step'; readonly id: string }
  | { readonly kind: 'branch'; readonly decisionId: string; readonly branchId: string };

export interface DiagramProps {
  readonly flowKind: ApprovalFlowKind;
  readonly spec: ApprovalFlowSpec;
  readonly editable: boolean;
  /** Mã nút có lỗi (đánh dấu cam). */
  readonly problemNodeIds?: ReadonlySet<string>;
  readonly onOpen: (target: DiagramTarget) => void;
  readonly onInsert: (index: number, what: 'step' | 'decision') => void;
  readonly onAddStep: (slot: StepSlot) => void;
  readonly onAddBranch: (decisionId: string) => void;
}

function InsertButton({ index, spec, editable, onInsert }: { index: number; spec: ApprovalFlowSpec; editable: boolean; onInsert: DiagramProps['onInsert'] }) {
  if (!editable) return <span className={local.link} aria-hidden />;
  const insertStep = canInsertStep(spec);
  const insertDecision = canInsertDecision(spec, index);
  return (
    <span className={local.link}>
      <span style={{ display: 'inline-flex', gap: 4, position: 'relative' }}>
        <button type="button" className={local.plus} disabled={!insertStep} title="Thêm bước duyệt vào đây" aria-label="Thêm bước duyệt vào đây" onClick={() => onInsert(index, 'step')}>
          <Plus size={14} />
        </button>
        <button type="button" className={local.plus} disabled={!insertDecision} title="Thêm điều kiện vào đây" aria-label="Thêm điều kiện vào đây" onClick={() => onInsert(index, 'decision')}>
          <GitBranch size={13} />
        </button>
      </span>
    </span>
  );
}

function StepCard({
  step,
  number,
  warn,
  onOpen,
}: {
  step: ApprovalFlowStepNode;
  number: number | undefined;
  warn: boolean;
  onOpen: () => void;
}) {
  return (
    <button type="button" className={warn ? `${local.stepCard} ${local.stepCardWarn}` : local.stepCard} onClick={onOpen} aria-label={`Bước duyệt ${number ?? ''} ${step.name || 'chưa đặt tên'}`}>
      <span className={local.stepTitle}>
        <span className={local.stepNo}>#{number}</span>
        <span>{step.name || 'Chưa đặt tên'}</span>
      </span>
      <span className={local.stepWho}>{describeApprovers(step)}</span>
      <span className={local.stepState}>Chờ duyệt</span>
    </button>
  );
}

function AddStep({ slot, onAddStep }: { slot: StepSlot; onAddStep: DiagramProps['onAddStep'] }) {
  return (
    <button type="button" className={local.plus} title="Thêm bước duyệt vào nhánh này" aria-label="Thêm bước duyệt vào nhánh này" onClick={() => onAddStep(slot)}>
      <Plus size={14} />
    </button>
  );
}

function DecisionBlock({
  node,
  index,
  numbers,
  props,
}: {
  node: ApprovalFlowDecisionNode;
  index: number;
  numbers: Map<string, number>;
  props: DiagramProps;
}) {
  const { editable, problemNodeIds, onOpen, onAddStep, onAddBranch, flowKind } = props;
  const warn = problemNodeIds?.has(node.id) ?? false;
  return (
    <div className={local.decision} role="group" aria-label={`Khối điều kiện ${index + 1}`}>
      <div className={local.decisionTools}>
        <GitBranch size={13} aria-hidden /> Điều kiện
        {editable ? (
          <button type="button" className={local.plus} title="Thêm điều kiện" aria-label="Thêm điều kiện vào khối này" onClick={() => onAddBranch(node.id)}>
            <Plus size={14} />
          </button>
        ) : null}
      </div>
      {node.branches.map((branch, branchIndex) => (
        <div key={branch.id}>
          <div className={local.row}>
            <button
              type="button"
              className={local.cond}
              style={warn ? { borderColor: '#b45309' } : undefined}
              onClick={() => onOpen({ kind: 'branch', decisionId: node.id, branchId: branch.id })}
              aria-label={`Điều kiện ${branch.name || branchIndex + 1}`}
            >
              <span className={local.condHead}>
                <GitBranch size={14} aria-hidden /> {branch.name || `Điều kiện ${branchIndex + 1}`}
              </span>
              <span className={local.condText}>{describeBranch(flowKind, branch)}</span>
            </button>
            <span className={local.branchLink}>Thỏa mãn</span>
            <span className={local.branchSteps}>
              {branch.steps.map((step) => (
                <StepCard key={step.id} step={step} number={numbers.get(step.id)} warn={problemNodeIds?.has(node.id) ?? false} onOpen={() => onOpen({ kind: 'step', id: step.id })} />
              ))}
              {!branch.steps.length ? <span className={local.direct}>Duyệt thẳng</span> : null}
              {editable ? <AddStep slot={{ decisionId: node.id, branchId: branch.id }} onAddStep={onAddStep} /> : null}
            </span>
          </div>
          <div className={local.elseLabel}>Không thỏa mãn ↓</div>
        </div>
      ))}
      <div className={local.row}>
        <div className={`${local.cond} ${local.condElse}`}>
          <span className={local.condHead}>Còn lại</span>
          <span className={local.condText}>Không điều kiện nào ở trên thỏa mãn</span>
        </div>
        <span className={local.branchLink}>Đi theo</span>
        <span className={local.branchSteps}>
          {node.otherwise.map((step) => (
            <StepCard key={step.id} step={step} number={numbers.get(step.id)} warn={warn} onOpen={() => onOpen({ kind: 'step', id: step.id })} />
          ))}
          {!node.otherwise.length ? <span className={local.direct}>Duyệt thẳng</span> : null}
          {editable ? <AddStep slot={{ decisionId: node.id, branchId: 'otherwise' }} onAddStep={onAddStep} /> : null}
        </span>
      </div>
    </div>
  );
}

/**
 * Sơ đồ duyệt: Bắt đầu → các nút (bước duyệt, khối điều kiện) → Đã duyệt. Khối điều kiện liệt kê các điều kiện xét lần
 * lượt, mỗi điều kiện kèm các bước đi theo khi "Thỏa mãn"; "Không thỏa mãn" xuống điều kiện kế, cuối cùng là "Còn lại".
 * Màn rộng vẽ ngang, màn hẹp xếp dọc như danh sách (sửa bằng nút, không kéo thả).
 */
export function ApprovalFlowDiagram(props: DiagramProps) {
  const { spec, editable, problemNodeIds, onOpen, onInsert } = props;
  const numbers = numberSteps(spec);
  return (
    <div className={local.canvas} role="group" aria-label="Sơ đồ quy trình duyệt">
      <span className={`${local.pill} ${local.pillStart}`}>
        <Play size={14} aria-hidden /> Bắt đầu
      </span>
      <InsertButton index={0} spec={spec} editable={editable} onInsert={onInsert} />
      {spec.nodes.map((node, index) => (
        <FragmentNode key={node.id} index={index} node={node} numbers={numbers} props={props} warn={problemNodeIds?.has(node.id) ?? false} onOpen={onOpen} onInsert={onInsert} />
      ))}
      <span className={`${local.pill} ${local.pillEnd}`}>
        <Check size={14} aria-hidden /> Đã duyệt
      </span>
    </div>
  );
}

function FragmentNode({
  index,
  node,
  numbers,
  props,
  warn,
  onOpen,
  onInsert,
}: {
  index: number;
  node: ApprovalFlowSpec['nodes'][number];
  numbers: Map<string, number>;
  props: DiagramProps;
  warn: boolean;
  onOpen: DiagramProps['onOpen'];
  onInsert: DiagramProps['onInsert'];
}) {
  return (
    <>
      {node.type === 'step' ? (
        <StepCard step={node} number={numbers.get(node.id)} warn={warn} onOpen={() => onOpen({ kind: 'step', id: node.id })} />
      ) : (
        <DecisionBlock node={node} index={index} numbers={numbers} props={props} />
      )}
      <InsertButton index={index + 1} spec={props.spec} editable={props.editable} onInsert={onInsert} />
    </>
  );
}
