import { useQuery } from "@tanstack/react-query";
import { Button, Card, Empty, ProgressBar } from "../../../components/UI";
import { services } from "../../../services/api";
import { errorMessage } from "../../../services/errors";
import type { DashboardRange } from "../../../types";
import { ActivityKpis } from "./ActivityKpis";
import { DirectoryCompleteness } from "./DirectoryCompleteness";
import { RegistrationsOverTime } from "./RegistrationsOverTime";
import { SearchesVisitsTrend } from "./SearchesVisitsTrend";
import { VisitsByAccountType } from "./VisitsByAccountType";
import { VisitsByDestinationType } from "./VisitsByDestinationType";

export const dashboardAnalyticsQueryKey = (range: DashboardRange) => ["dashboard-analytics", range] as const;
