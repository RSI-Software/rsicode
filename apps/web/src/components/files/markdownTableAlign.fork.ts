import type { Node } from "@milkdown/prose/model";
import { Plugin, type Transaction } from "@milkdown/prose/state";
import { gfm, keepTableAlignPlugin } from "@milkdown/preset-gfm";
import { $prose } from "@milkdown/utils";

// `keepTableAlignPlugin` walks the whole document on every keystroke, which
// stalls typing in a large file. This copy checks only the tables a change touched.
const tableAlign = $prose(
  () =>
    new Plugin({
      appendTransaction: (transactions: readonly Transaction[], _oldState, state) => {
        const tr = state.tr;
        const align = (table: Node, tablePos: number) => {
          const header = table.firstChild;
          table.forEach((row, rowOffset) => {
            row.forEach((cell, cellOffset, index) => {
              const alignment = header?.maybeChild(index)?.attrs["alignment"];
              if (cell.type.name !== "table_cell" || alignment === cell.attrs["alignment"]) return;
              tr.setNodeMarkup(tablePos + 2 + rowOffset + cellOffset, undefined, {
                ...cell.attrs,
                alignment,
              });
            });
          });
        };
        transactions.forEach((transaction, index) =>
          transaction.mapping.maps.forEach((map, step) =>
            map.forEach((_oldFrom, _oldTo, from, to) => {
              const later = [
                transaction.mapping.slice(step + 1),
                ...transactions.slice(index + 1).map((next) => next.mapping),
              ];
              const [start = 0, end = 0] = [from, to].map((position) =>
                later.reduce((mapped, mapping) => mapping.map(mapped), position),
              );
              state.doc.nodesBetween(start, end, (node, pos) => {
                if (node.type.name !== "table") return true;
                align(node, pos);
                return false;
              });
            }),
          ),
        );
        return tr.docChanged ? tr : null;
      },
    }),
);

export const gfmPreset = [...gfm.filter((plugin) => plugin !== keepTableAlignPlugin), tableAlign];
