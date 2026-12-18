import React from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Text } from "@dynatrace/strato-components/typography";
import Colors from "@dynatrace/strato-design-tokens/colors";

export const Kpi = ({
  label,
  value,
  critical = false,
}: {
  label: string;
  value: number | string;
  critical?: boolean;
}) => (
  <Flex
    flexDirection="column"
    gap={4}
    padding={16}
    style={{
      background: Colors.Background.Container.Neutral.Default,
      borderRadius: 8,
      minWidth: 180,
      flex: 1,
    }}
  >
    <Text style={{ color: Colors.Text.Neutral.Default, opacity: 0.8 }}>{label}</Text>
    <Text
      style={{
        fontSize: 32,
        fontWeight: 600,
        color: critical ? Colors.Text.Critical.Default : Colors.Text.Neutral.Default,
      }}
    >
      {value}
    </Text>
  </Flex>
);
